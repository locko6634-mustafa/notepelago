# Security

Fixes go into the latest release only.

If you find a way for a note, a file name or another file in the notes folder to run code, reach the network, or read or
write outside that folder, please do not describe it in a public issue. If the repository offers *Report a vulnerability*
on its **Security** tab, use that. Otherwise open an issue that only says you have a security report, without details,
and you will be asked where to send it.

What the app relies on: the page runs in a sandbox under a strict content security policy, its network access is blocked,
note HTML goes through DOMPurify, and every path is checked in the main process (`electron/vault.js`,
`electron/protocol.js`).
