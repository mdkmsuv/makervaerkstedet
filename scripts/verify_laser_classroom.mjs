// Run the current installed pupil editor and teacher panel in disposable
// fixtures. Never read a local teacher code or use an existing school queue.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const report = process.env.MKV_BROWSER_REPORT || path.join(root,'.runtime','laser-classroom');
for (const name of ['test_laser_submission_browser.cjs','test_laser_workflow_browser.cjs','test_plate_camera_browser.cjs']) {
  const result = spawnSync(process.execPath, [path.join(root,'tests',name)], {
    cwd:root, windowsHide:true, stdio:'inherit',
    env:{...process.env,MKV_BROWSER_REPORT:report,ELEVHUB_LASER_SUBMISSION_OUTPUT:report}
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status || 1;
    break;
  }
}
