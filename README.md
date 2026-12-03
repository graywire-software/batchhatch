<img width="64" height="64" alt="egg-yolk" src="https://github.com/user-attachments/assets/ebc6d611-1b56-4db4-800c-47ea72de83a7" />

# batchhatch

batchhatch is a desktop utility for batch file management. It support multiple actions like bulk renaming, conversion, resizing, and AI-upscaling. Everything is performed on-device, offline, and egg-themed.


<img width="40%" height="auto" alt="mac light mode" src="https://github.com/user-attachments/assets/02900cc1-480f-4004-be18-9343bd05bab8" />
<img width="40%" height="auto" alt="mac dark mode" src="https://github.com/user-attachments/assets/fff82932-317b-4b67-a2d2-e908f5173394" />
<img width="40%" height="auto" alt="screenshot-windows-rename-dark" src="https://github.com/user-attachments/assets/ecae90ab-5c13-4996-bc98-8243a29972e9" />
<img width="40%" height="auto" alt="screenshot-windows-convert-light" src="https://github.com/user-attachments/assets/782d3e26-aeeb-4fe2-9610-0775b64dc581" />


## usage

1. Drop files into the window or click **Add files**.
2. Set up **Rename**, **Convert**, or **Resize**. Use **Add Action** to chain rename actions, or choose **AI Photo** or **AI Cartoon** under **Resize** to upscale images.
3. For conversion or resizing, choose where to save your files.
4. Review the names in **Export**, then click **Hatch**.

Renaming alone changes filenames in place. Conversion and resizing create new files and keep the originals. Save settings you use often as a preset.

See [rename expressions](docs/rename-expressions.md) for numbering and dates, or use **Help** in the app.

## building

Use Node.js 24 and follow the setup and packaging instructions for your platform. Packages are written to `dist/`. [Windows build guide](docs/windows-native.md) · [macOS build guide](docs/macos-native.md)

## license

batchhatch is released under the [MIT License](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for dependency licenses and attributions.
