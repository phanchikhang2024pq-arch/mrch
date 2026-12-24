#!/usr/bin/env node
/**
 * Script tự động chuyển thiệp Giáng Sinh HTML (Canvas + CSS + SVG + Ảnh Polaroid)
 * sang video MP4 Full HD 60fps mượt tuyệt đối bằng Playwright + FFmpeg.
 *
 * Cách chạy nhanh:
 *   1) Cài thư viện 1 lần:
 *        npm install playwright
 *        npx playwright install chromium
 *      (Cần cài sẵn FFmpeg trong PATH trên máy.)
 *
 *   2) Đặt file export-mp4.js chung thư mục với file .html, anh1..anh5.jpg và noel.mp3
 *      rồi chạy:
 *        node export-mp4.js noel-kim-ngan-tuan-loc.html
 *        node export-mp4.js noel-kim-ngan.html --vertical
 *        node export-mp4.js noel-phuong-vi.html --fps 30 --fast
 *
 * Các tùy chọn:
 *   --vertical        Xuất video dọc 9:16 (1080x1920 — TikTok / Reels / Shorts)
 *   --fps <số>        Tốc độ khung hình (mặc định: 60)
 *   --duration <giây> Thời lượng video (tự nhận 28s hoặc 26s theo từng mẫu)
 *   --width <px>      Độ rộng viewport tùy chỉnh (không dùng chung --vertical)
 *   --height <px>     Chiều cao viewport tùy chỉnh (không dùng chung --vertical)
 *   --audio <file>    Đường dẫn file nhạc khác (mặc định tự tìm noel.mp3)
 *   --no-audio        Không ghép âm thanh
 *   --fast            Xuất nhanh hơn (dùng khung JPEG chất lượng 95 thay vì PNG)
 *   --out <file.mp4>  Đặt tên file MP4 đầu ra
 */

"use strict";

const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn, spawnSync } = require("child_process");
const { once } = require("events");

// Kiểm tra module playwright đã được cài đặt chưa
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch (err) {
  console.error("Chưa cài Playwright. Hãy chạy 2 lệnh sau trong thư mục này:");
  console.error("  npm install playwright");
  console.error("  npx playwright install chromium");
  process.exit(1);
}

// Thời lượng 1 vòng lặp mặc định ứng với từng mẫu HTML hiện có
const KNOWN_DURATIONS = {
  "noel-kim-ngan.html": 28.0,
  "noel-phuong-vi.html": 26.0,
  "noel-kim-ngan-tuan-loc.html": 26.0
};

// Bảng MIME type cho server HTTP nội bộ phục vụ ảnh, nhạc và HTML cục bộ
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4"
};

/**
 * Phân tích tham số dòng lệnh đơn giản (không cần thư viện ngoài).
 */
function parseArgs(argv) {
  const opts = {
    input: null,
    out: null,
    fps: 60,
    duration: null,
    vertical: false,
    width: null,
    height: null,
    audio: null,
    noAudio: false,
    fast: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--vertical" || arg === "-v") {
      opts.vertical = true;
    } else if (arg === "--no-audio") {
      opts.noAudio = true;
    } else if (arg === "--fast") {
      opts.fast = true;
    } else if (arg === "--fps" && argv[i + 1]) {
      opts.fps = Math.max(15, Math.min(120, Number(argv[++i]) || 60));
    } else if (arg === "--duration" && argv[i + 1]) {
      opts.duration = Math.max(1, Number(argv[++i]) || 26);
    } else if (arg === "--width" && argv[i + 1]) {
      opts.width = Math.max(320, Math.round(Number(argv[++i]) || 1280));
    } else if (arg === "--height" && argv[i + 1]) {
      opts.height = Math.max(240, Math.round(Number(argv[++i]) || 720));
    } else if (arg === "--audio" && argv[i + 1]) {
      opts.audio = argv[++i];
    } else if (arg === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (!arg.startsWith("-") && !opts.input) {
      opts.input = arg;
    }
  }

  return opts;
}

/**
 * Tự tìm file HTML mặc định nếu người dùng không truyền tên file.
 */
function resolveInputHtml(inputArg) {
  if (inputArg) {
    const full = path.resolve(process.cwd(), inputArg);
    if (!fs.existsSync(full)) {
      throw new Error(`Không tìm thấy file HTML: ${full}`);
    }
    return full;
  }

  const preferred = [
    "noel-kim-ngan-tuan-loc.html",
    "noel-kim-ngan.html",
    "noel-phuong-vi.html"
  ];
  for (const name of preferred) {
    const candidate = path.resolve(process.cwd(), name);
    if (fs.existsSync(candidate)) return candidate;
  }

  const fallback = fs
    .readdirSync(process.cwd())
    .find((f) => f.toLowerCase().endsWith(".html"));
  if (!fallback) {
    throw new Error("Không tìm thấy file .html nào trong thư mục hiện tại.");
  }
  return path.resolve(process.cwd(), fallback);
}

/**
 * Kiểm tra FFmpeg đã có sẵn trong biến môi trường PATH hay chưa.
 */
function verifyFfmpeg() {
  const res = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  if (res.error || res.status !== 0) {
    console.error("Không tìm thấy FFmpeg trên máy. Hãy cài đặt trước khi chạy:");
    console.error("  - Windows (PowerShell): winget install Gyan.FFmpeg");
    console.error("  - macOS (Homebrew):     brew install ffmpeg");
    console.error("  - Linux (Ubuntu/Deb):   sudo apt install ffmpeg");
    process.exit(1);
  }
}

/**
 * Mở server HTTP nội bộ trên cổng ngẫu nhiên để tải HTML/ảnh/font mượt nhất.
 */
function startStaticServer(baseDir) {
  return new Promise((resolve, reject) => {
    const safeRoot = path.resolve(baseDir);

    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        let decoded = decodeURIComponent(reqUrl.pathname);
        if (decoded === "/") decoded = "/index.html";

        const filePath = path.resolve(safeRoot, "." + decoded);
        // Ngăn chặn truy cập ra ngoài thư mục chứa file HTML
        if (
          filePath !== safeRoot &&
          !filePath.startsWith(safeRoot + path.sep)
        ) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }

        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const mime = MIME_TYPES[ext] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": mime });
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end("Server error");
      }
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

/**
 * Mã tiêm vào trang web để khóa thời gian ảo (Virtual Clock):
 * Giúp chụp từng khung hình chuẩn xác theo đúng FPS ngay cả trên máy cấu hình yếu.
 * Đồng bộ cả requestAnimationFrame, setTimeout, performance.now, Date.now
 * lẫn CSS @keyframes & CSS transitions qua Web Animations API.
 */
function installVirtualClockScript() {
  const baseDateNow = Date.now();
  let virtualTime = 0;
  let nextTimerId = 1;
  let nextRafId = 1;

  const timers = new Map();
  let rafQueue = new Map();
  const animState = new WeakMap();

  const origNow = performance.now.bind(performance);
  const origDateNow = Date.now.bind(Date);

  // Ghi đè đồng hồ JS để vòng lặp <canvas> và chữ chạy theo bước thời gian ảo cố định
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: function () {
      return virtualTime;
    }
  });

  Date.now = function () {
    return baseDateNow + virtualTime;
  };

  window.requestAnimationFrame = function (cb) {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };

  window.cancelAnimationFrame = function (id) {
    rafQueue.delete(id);
  };

  window.setTimeout = function (fn, delay) {
    const args = Array.prototype.slice.call(arguments, 2);
    const id = nextTimerId++;
    const waitMs = Math.max(0, Number(delay) || 0);
    timers.set(id, { id, fn, args, runAt: virtualTime + waitMs });
    return id;
  };

  window.clearTimeout = function (id) {
    timers.delete(id);
  };

  // Đẩy toàn bộ animation CSS & transition sang thời gian ảo
  function syncWebAnimations(stepMs) {
    if (typeof document.getAnimations !== "function") return;
    const anims = document.getAnimations({ subtree: true });
    for (let i = 0; i < anims.length; i++) {
      const a = anims[i];
      try {
        if (!animState.has(a)) {
          a.pause();
          a.currentTime = 0;
          animState.set(a, { t: 0 });
        } else {
          const st = animState.get(a);
          st.t += stepMs;
          a.currentTime = st.t;
        }
      } catch (e) {
        // Bỏ qua các animation đã tự kết thúc trong lúc đọc
      }
    }
  }

  /**
   * Tiến đồng hồ ảo thêm `stepMs` mili-giây và chạy toàn bộ timer, rAF, CSS animation.
   */
  window.__stepVirtualFrame = function (stepMs) {
    virtualTime += stepMs;

    // 1. Thực thi mọi setTimeout đến hạn (sắp xếp theo thứ tự thời gian)
    let guard = 0;
    while (guard < 500) {
      guard++;
      let due = null;
      timers.forEach((entry) => {
        if (entry.runAt <= virtualTime) {
          if (!due || entry.runAt < due.runAt) due = entry;
        }
      });
      if (!due) break;
      timers.delete(due.id);
      try {
        if (typeof due.fn === "function") {
          due.fn.apply(window, due.args);
        }
      } catch (e) {}
    }

    // 2. Thực thi toàn bộ callback requestAnimationFrame của khung hình này
    const currentRafs = Array.from(rafQueue.values());
    rafQueue.clear();
    for (let i = 0; i < currentRafs.length; i++) {
      try {
        currentRafs[i](virtualTime);
      } catch (e) {}
    }

    // 3. Ép trình duyệt cập nhật layout để phát hiện transition mới kích hoạt bởi class .visible
    if (document.body) {
      void document.body.offsetHeight;
    }

    // 4. Đồng bộ CSS animations (tuần lộc phi nước đại, đèn nháy, dây treo đung đưa, fade chữ...)
    syncWebAnimations(stepMs);
  };

  // Lưu tham chiếu gốc để dùng nếu cần kiểm tra nội bộ
  window.__origClock = { origNow, origDateNow };
}

/**
 * Tạo thanh tiến độ đơn giản trên terminal.
 */
function printProgress(current, total, startMs) {
  const ratio = current / total;
  const pct = (ratio * 100).toFixed(1).padStart(5, " ");
  const barLen = 26;
  const filled = Math.round(ratio * barLen);
  const bar = "█".repeat(filled) + "░".repeat(barLen - filled);
  const elapsed = (Date.now() - startMs) / 1000;
  const eta = current > 0 ? (elapsed / ratio - elapsed) : 0;
  process.stdout.write(
    `\r  [${bar}] ${pct}%  (${current}/${total} khung | Còn khoảng ${eta.toFixed(0)}s)   `
  );
}

/**
 * Luồng chính: khởi động server nội bộ -> mở Chromium -> xuất từng frame -> FFmpeg ghép MP4.
 */
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  verifyFfmpeg();

  const htmlPath = resolveInputHtml(opts.input);
  const baseDir = path.dirname(htmlPath);
  const htmlFile = path.basename(htmlPath);
  const stem = path.basename(htmlFile, path.extname(htmlFile));

  const duration = opts.duration ?? KNOWN_DURATIONS[htmlFile] ?? 26.0;
  const fps = opts.fps;
  const totalFrames = Math.round(duration * fps);
  const stepMs = 1000 / fps;

  // Thiết lập kích thước khung hình chuẩn Full HD:
  // - Ngang 16:9: viewport 1280x720 × dpr 1.5 = 1920x1080 (tỷ lệ chữ, ảnh, tuần lộc đẹp cân đối)
  // - Dọc 9:16:   viewport 540x960 × dpr 2.0   = 1080x1920 (tự kích hoạt giao diện mobile dọc)
  let viewport;
  let deviceScaleFactor;
  if (opts.vertical) {
    viewport = { width: 540, height: 960 };
    deviceScaleFactor = 2;
  } else if (opts.width && opts.height) {
    viewport = { width: opts.width, height: opts.height };
    deviceScaleFactor = 1;
  } else {
    viewport = { width: 1280, height: 720 };
    deviceScaleFactor = 1.5;
  }

  const outFile = opts.out
    ? path.resolve(process.cwd(), opts.out)
    : path.resolve(baseDir, `${stem}${opts.vertical ? "-doc" : ""}.mp4`);

  // Tự động phát hiện file nhạc noel.mp3 cùng thư mục (nếu không tắt --no-audio)
  let audioPath = null;
  if (!opts.noAudio) {
    const candidateAudio = opts.audio
      ? path.resolve(process.cwd(), opts.audio)
      : path.resolve(baseDir, "noel.mp3");
    if (fs.existsSync(candidateAudio)) {
      audioPath = candidateAudio;
    }
  }

  console.log("=== BẮT ĐẦU XUẤT VIDEO MP4 ===");
  console.log(`  File nguồn : ${htmlFile}`);
  console.log(`  Đầu ra     : ${path.basename(outFile)}`);
  console.log(
    `  Kích thước : ${Math.round(viewport.width * deviceScaleFactor)}x${Math.round(
      viewport.height * deviceScaleFactor
    )} @ ${fps}fps | ${duration.toFixed(1)}s (${totalFrames} khung)`
  );
  console.log(
    `  Âm thanh   : ${audioPath ? path.basename(audioPath) : "Không có (xuất im lặng)"}`
  );

  // Kiểm tra nhanh 5 ảnh thật anh1..anh5.jpg
  const foundPhotos = [];
  for (let i = 1; i <= 5; i++) {
    if (fs.existsSync(path.resolve(baseDir, `anh${i}.jpg`))) {
      foundPhotos.push(`anh${i}.jpg`);
    }
  }
  if (foundPhotos.length === 0) {
    console.log("  Lưu ý      : Chưa thấy anh1..anh5.jpg cùng thư mục (sẽ dùng ảnh minh họa SVG).");
  } else if (foundPhotos.length < 5) {
    console.log(`  Lưu ý      : Đã nạp ${foundPhotos.length}/5 ảnh (${foundPhotos.join(", ")}).`);
  } else {
    console.log("  Hình ảnh   : Đã tìm thấy đầy đủ anh1.jpg → anh5.jpg");
  }

  let server = null;
  let browser = null;
  let ffmpeg = null;

  try {
    const srv = await startStaticServer(baseDir);
    server = srv.server;
    const url = `http://127.0.0.1:${srv.port}/${encodeURIComponent(htmlFile)}`;

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor,
      reducedMotion: "no-preference"
    });
    const page = await context.newPage();

    // Khóa đồng hồ ảo ngay trước khi mã JS trong trang chạy
    await page.addInitScript(installVirtualClockScript);

    await page.goto(url, { waitUntil: "load", timeout: 30000 });

    // Ẩn nút phát nhạc và nút chọn ảnh để video sạch sẽ hoàn toàn
    await page.addStyleTag({
      content:
        "#musicBtn, #photoPickBtn { display: none !important; opacity: 0 !important; visibility: hidden !important; }"
    });

    // Đợi font tiếng Việt (Google Fonts) tải xong (tối đa 6s để vẫn chạy được khi offline)
    await Promise.race([
      page.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve())),
      new Promise((resolve) => setTimeout(resolve, 6000))
    ]);

    // Đảm bảo tất cả ảnh (hoặc ảnh SVG dự phòng) đã tải xong hoàn toàn
    for (let retry = 0; retry < 30; retry++) {
      const allComplete = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll("img"));
        return imgs.every((img) => img.complete);
      });
      if (allComplete) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // Dựng lệnh FFmpeg nhận dòng ảnh liên tiếp từ stdin
    const imgFormat = opts.fast ? "jpeg" : "png";
    const ffmpegArgs = [
      "-y",
      "-f", "image2pipe",
      "-c:v", imgFormat === "jpeg" ? "mjpeg" : "png",
      "-framerate", String(fps),
      "-i", "-"
    ];

    if (audioPath) {
      ffmpegArgs.push(
        "-stream_loop", "-1",
        "-i", audioPath,
        "-t", duration.toFixed(3),
        "-map", "0:v:0",
        "-map", "1:a:0"
      );
    }

    // scale=trunc(iw/2)*2:trunc(ih/2)*2 đảm bảo kích thước chẵn cho chuẩn yuv420p
    ffmpegArgs.push(
      "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v", "libx264",
      "-preset", opts.fast ? "veryfast" : "medium",
      "-crf", opts.fast ? "20" : "17",
      "-pix_fmt", "yuv420p"
    );

    if (audioPath) {
      const fadeStart = Math.max(0, duration - 1.8).toFixed(3);
      ffmpegArgs.push(
        "-c:a", "aac",
        "-b:a", "192k",
        "-af", `afade=t=out:st=${fadeStart}:d=1.8`
      );
    }

    ffmpegArgs.push("-movflags", "+faststart", outFile);

    ffmpeg = spawn("ffmpeg", ffmpegArgs, {
      stdio: ["pipe", "ignore", "pipe"]
    });

    let stderrLog = "";
    ffmpeg.stderr.on("data", (chunk) => {
      stderrLog += chunk.toString();
      if (stderrLog.length > 6000) stderrLog = stderrLog.slice(-6000);
    });

    const ffmpegExit = new Promise((resolve, reject) => {
      ffmpeg.on("error", reject);
      ffmpeg.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg thoát với mã ${code}:\n${stderrLog}`));
      });
    });

    // Vòng lặp kết xuất từng khung hình theo đồng hồ ảo
    const startMs = Date.now();
    for (let i = 0; i < totalFrames; i++) {
      await page.evaluate((ms) => window.__stepVirtualFrame(ms), i === 0 ? 0 : stepMs);

      const screenshotOpts =
        imgFormat === "jpeg"
          ? { type: "jpeg", quality: 95, animations: "allow" }
          : { type: "png", animations: "allow" };

      const frameBuf = await page.screenshot(screenshotOpts);
      if (!ffmpeg.stdin.write(frameBuf)) {
        await once(ffmpeg.stdin, "drain");
      }

      if (i % 15 === 0 || i === totalFrames - 1) {
        printProgress(i + 1, totalFrames, startMs);
      }
    }

    process.stdout.write("\n");
    console.log("  Đang hoàn tất đóng gói MP4...");
    ffmpeg.stdin.end();
    await ffmpegExit;

    const sizeMb = (fs.statSync(outFile).size / (1024 * 1024)).toFixed(2);
    console.log(`=== HOÀN TẤT! Đã xuất: ${outFile} (${sizeMb} MB) ===`);
  } finally {
    if (ffmpeg && !ffmpeg.killed) {
      try {
        ffmpeg.stdin.destroy();
      } catch (e) {}
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (server) {
      server.close();
    }
  }
}

main().catch((err) => {
  console.error("\nĐã xảy ra lỗi khi xuất video:", err.message || err);
  process.exit(1);
});
