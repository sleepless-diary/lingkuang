# 灵框 · 手机 APK 打包（2026-12-08）

> 给接手的人/AI：APK 是 **Capacitor 壳 + 我们自己的手机页**，页面是**本地打包**进去的（离线可用），
> 要连电脑时在 App 里填「电脑地址」。别改成 `server.url` 指向电脑 —— 那样没网就打不开。

---

## 一、它是什么

- `cap-web/`：把 `app-dist/` 复制一份，**把 `mobile.html` 改名成 `index.html`**
  （Capacitor 只认 index.html，桌面那份不能进 APK）。由 `tools/make-cap-web.cjs` 生成，**不进仓库**。
- `android/`：Capacitor 生成的安卓工程（进仓库，构建产物忽略）。
- `capacitor.config.json`：`appId com.lingkuang.app`、`appName 灵框`、`webDir cap-web`、
  `android.allowMixedContent`（局域网是 http）、`server.androidScheme: http`。
- `android/app/src/main/AndroidManifest.xml` 里加了 `android:usesCleartextTraffic="true"` ——
  不加的话 Android 9+ 直接拦掉 `http://192.168.x.x:8789`。

## 二、环境（仓库内自带，不装系统级）

| 东西 | 放哪 | 怎么来的 |
| --- | --- | --- |
| JDK 17（Temurin 解压版） | `.tools/jdk/jdk-17*` | `curl.exe -L -o .tools/jdk17.zip https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse` → `Expand-Archive` |
| Android SDK | `.tools/android-sdk` | `commandlinetools-win-17093898_latest.zip` 解压成 `cmdline-tools/latest`，再 `sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"` |

⚠️ 两个坑：
1. `sdkmanager` 的 `.bat` 过 `cmd.exe` 时 **`;` 会被当参数分隔符** —— 直接把命令写进一个 `.bat` 里跑，
   别从 PowerShell 传 `"platforms;android-34"`（会变成 "Package platforms not found"）。
2. 这台环境的 shell 里带着 `ELECTRON_RUN_AS_NODE=1`，跟安卓无关，但跑 electron 测试时要删掉。

## 三、一次构建

```powershell
npm run apk
```

= `vite build` → `node tools/make-cap-web.cjs` → `cap sync android` → `node tools/build-apk.cjs`
（最后这一步会写 `android/local.properties`、设好 `JAVA_HOME/ANDROID_HOME`、跑 `gradlew assembleDebug`）。

产物：`android/app/build/outputs/apk/debug/app-debug.apk`（约 19.5 MB，debug 签名）。

## 四、装到手机

1. 把 APK 拷到手机（数据线 / `python -m http.server` / 网盘都行）；
2. 允许「安装未知来源应用」；
3. 打开「灵框」→ 右下角 AI → 实验室 → AI 设置：
   - **电脑地址**：`http://<电脑局域网IP>:8789`（地址里带 `?t=配对码` 也行，会自动拆出来）
   - **配对码**：`%APPDATA%\lingkuang\remote.json` 里的 `token`
   - 留空 = 不连电脑，只用手机上自己那份（离线）。

## 五、还没做的

- **图标/启动图**：现在是 Capacitor 默认的蓝图标 —— 要换成灵框自己的（`android/app/src/main/res/mipmap-*`）。
- **安卓返回键**：还没接管（设计要求见 `OFFLINE-2026-12-07.md` §四点五）。
- **真机验证**：本机没有模拟器/真机，只验到「构建成功 + manifest 正确 + 页面已打进 assets」。
- **release 签名**：现在是 debug 签名的 APK，自己装没问题；要发给别人得建 keystore（`npm run apk` 之外的事）。
