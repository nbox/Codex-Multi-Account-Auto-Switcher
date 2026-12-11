// Run on macOS after editing build/dmg-background.svg; commit both PNGs.
import { execFileSync } from "node:child_process";
import path from "node:path";

if (process.platform !== "darwin") throw new Error("DMG background regeneration requires macOS");

const assets = path.resolve(import.meta.dirname, "../build");
const retina = path.join(assets, "dmg-background@2x.png");
execFileSync("/usr/bin/osascript", [
  "-l",
  "JavaScript",
  "-e",
  `ObjC.import("AppKit");
    function run(argv) {
      const source = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
      const bitmap = $.NSBitmapImageRep.imageRepWithData(source.TIFFRepresentation);
      const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
      if (!png.writeToFileAtomically(argv[1], true)) throw new Error("Cannot export DMG background");
    }`,
  path.join(assets, "dmg-background.svg"),
  retina,
]);
execFileSync("/usr/bin/sips", [
  "-z",
  "384",
  "560",
  retina,
  "--out",
  path.join(assets, "dmg-background.png"),
]);
