// Builds the Windows installer.
// electron-builder normally runs the new installer under Wine once, just to pull out the
// uninstaller. On machines without a working Wine we read the uninstaller straight out of the
// installer file instead (the same method electron-builder already uses on macOS).
if (process.platform !== 'win32') {
  require('app-builder-lib/out/util/macosVersion').isMacOsCatalina = () => true;
}
const { build, Platform, Arch } = require('electron-builder');
build({ targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never' })
  .then((files) => console.log('built', files.join(', ')))
  .catch((e) => { console.error(e); process.exit(1); });
