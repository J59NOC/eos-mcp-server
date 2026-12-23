# packageSmoke.test.ts fails on Windows with spawn EINVAL

`npm test` fails on Windows because `runCommand` in `test/packageSmoke.test.ts` starts `npm.cmd` with `execFile` and no shell. Current Node.js versions refuse to run `.cmd` files that way.

**Fix:** use a shell on Windows only, and quote arguments that contain spaces.

Reproduced on `ee56203` with Node.js 26.15.0 on Windows 11.
