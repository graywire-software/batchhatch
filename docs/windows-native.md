# Build and use batchhatch on Windows

Use Windows x64 and Node.js 24 with npm. Run these commands from the source folder.

| Command | Result |
| --- | --- |
| `npm run start:windows` | Build and launch the native app |
| `npm run build:windows:dev` | Build an unpacked app in `%LOCALAPPDATA%/batchhatch-build-v1/dist/windows-native/` |
| `npm run build:windows` | Create the installer, portable EXE, and SHA-256 checksums in `dist/windows-native/` |

The build stages sources on local disk and installs build dependencies there. Close the native app before rebuilding. The installer and portable app bundle the runtime and conversion tools.

## Use the app

- Drop files into the window or choose **Add files**. **Ctrl+N** opens a new batch.
- Use **Add Action** to chain rename operations and review the final names in **Export** before clicking **Hatch**. See [rename expressions](rename-expressions.md) for numbering and dates.
- Select **Save to** to set the destination for conversion or resizing. Conversion and resizing preserve the originals.
- Markdown, TXT, DOCX, RTF, and ODT can export to PDF. Image links must use relative paths inside the source folder. PDF and legacy DOC inputs support text extraction.
- Use [Explorer integration](windows-shell.md) to open file selections in a new batch or [AI upscaling](ai-upscaling.md) to enlarge images.

## Check a build

Run `npm run test:windows` after building the unpacked app. Run `npm run test:windows:package` after packaging to check the installer and portable EXE. The package test needs an unlocked desktop and a machine without an existing batchhatch installation or shortcut.
