# Windows Explorer integration

The Windows installer enables **Add to batch**. Select files in Explorer and choose the command to open them together in a new batch. It appears in the Windows 11 main context menu when Windows trusts the shell signer. Otherwise, find it under **Show more options**.

For the portable app, use **Help > Enable Explorer shortcut** to add the command under **Show more options**. Keep the portable EXE at the configured path. Use **Help > Remove Explorer shortcut** to remove the command before moving the EXE.

## Build and sign

Run `npm run build:windows` on Windows x64. The packaging script builds and signs the Explorer extension and its identity package. For distribution, set `BATCHHATCH_SHELL_CERT_THUMBPRINT` to a trusted code-signing certificate with a private key in **Current User > Personal**. Keep the package publisher stable across updates.

The build uses development signing if you leave that setting empty. It exports the public certificate as `resources/shell/signing.cer` in the installed app. Windows must trust the signer to register the main-menu command. With administrator approval, reviewers can add the reviewed development certificate to **Local Computer > Trusted People** on a test machine. The installer uses the classic fallback if registration fails. After setting up trust, retry from **Help**.

Run `npm run test:windows:package` after packaging to check registration, file selection, and uninstall cleanup.
