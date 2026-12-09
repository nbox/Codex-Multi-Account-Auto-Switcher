// Run on macOS after editing build/icon.svg; commit the generated PNG, ICNS and ICO.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

if (process.platform !== "darwin") throw new Error("Icon regeneration requires macOS");

const assets = path.resolve(import.meta.dirname, "../build");
const temporary = mkdtempSync(path.join(tmpdir(), "codex-switcher-icons-"));
const run = (executable, args) => execFileSync(executable, args, { stdio: "pipe" });
const windowsSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const macFrames = [
  ["icp4", 16],
  ["icp5", 32],
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic10", 1024],
  ["ic11", 32], // 16 pt @2x
  ["ic12", 64], // 32 pt @2x
  ["ic13", 256], // 128 pt @2x
  ["ic14", 512], // 256 pt @2x
];

function icnsHeader(type, length) {
  const header = Buffer.alloc(8);
  header.write(type, "ascii");
  header.writeUInt32BE(length, 4);
  return header;
}

try {
  const master = path.join(temporary, "icon.png");
  run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    `ObjC.import("AppKit");
      function run(argv) {
        const source = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
        const bitmap = $.NSBitmapImageRep.imageRepWithData(source.TIFFRepresentation);
        const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
        if (!png.writeToFileAtomically(argv[1], true)) throw new Error("Cannot export icon SVG");
      }`,
    path.join(assets, "icon.svg"),
    master,
  ]);
  const frames = new Map([[1024, master]]);
  for (const size of new Set([16, 32, 64, 128, 256, 512, ...windowsSizes])) {
    const frame = path.join(temporary, `${size}.png`);
    run("/usr/bin/sips", ["-z", String(size), String(size), master, "--out", frame]);
    frames.set(size, frame);
  }

  // Modern ICNS entries wrap the same alpha PNG frames with type and length headers.
  const macImages = Buffer.concat(
    macFrames.flatMap(([type, size]) => {
      const png = readFileSync(frames.get(size));
      return [icnsHeader(type, 8 + png.length), png];
    }),
  );

  // ICO wraps one alpha PNG for each native Windows size; zero encodes a dimension of 256.
  const directory = Buffer.alloc(6 + 16 * windowsSizes.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(windowsSizes.length, 4);
  let offset = directory.length;
  const images = windowsSizes.map((size, index) => {
    const png = readFileSync(frames.get(size));
    const entry = 6 + 16 * index;
    directory[entry] = directory[entry + 1] = size % 256;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
    return png;
  });

  copyFileSync(master, path.join(assets, "icon.png"));
  writeFileSync(
    path.join(assets, "icon.icns"),
    Buffer.concat([icnsHeader("icns", 8 + macImages.length), macImages]),
  );
  writeFileSync(path.join(assets, "icon.ico"), Buffer.concat([directory, ...images]));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
