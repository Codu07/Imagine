"use strict";
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const local = path.join(root, ".mobile-tools");
const env = { ...process.env };
if (!env.JAVA_HOME && fs.existsSync(path.join(local, "jdk/Contents/Home")))
  env.JAVA_HOME = path.join(local, "jdk/Contents/Home");
if (!env.ANDROID_HOME && fs.existsSync(path.join(local, "sdk")))
  env.ANDROID_HOME = path.join(local, "sdk");
if (!env.JAVA_HOME || !env.ANDROID_HOME) {
  console.error(
    "需要 JDK 21 和 Android SDK 36。设置 JAVA_HOME / ANDROID_HOME，或按 mobile/README.md 安装隔离工具链。",
  );
  process.exit(1);
}
env.PATH = path.join(env.JAVA_HOME, "bin") + path.delimiter + env.PATH;
function run(cmd, args, cwd = root) {
  const r = spawnSync(cmd, args, { cwd, env, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status || 1);
}
run(process.execPath, ["scripts/sync-android-icon.cjs"]);
run("npm", ["run", "mobile:sync:android"]);
const release = process.argv.includes("--release");
run(
  "./gradlew",
  [
    release ? "assembleRelease" : "assembleDebug",
    "--no-daemon",
    "--max-workers=2",
  ],
  path.join(root, "mobile/android"),
);
const dir = path.join(root, "release-mobile");
fs.mkdirSync(dir, { recursive: true });
const name = release ? "app-release.apk" : "app-debug.apk";
const src = path.join(
  root,
  "mobile/android/app/build/outputs/apk",
  release ? "release" : "debug",
  name,
);
if (!fs.existsSync(src)) {
  console.error(
    "没有生成已签名安装包；正式发布需配置 IMAGINE_KEYSTORE 等签名环境变量。",
  );
  process.exit(1);
}
const target = path.join(
  dir,
  `Imagine-${require("../package.json").version}${release ? "" : "-debug"}.apk`,
);
fs.copyFileSync(src, target);
console.log("APK: " + target);
