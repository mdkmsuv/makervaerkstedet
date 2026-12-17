// Real TLS panel, print and laser APIs. No real devices or school queue.
'use strict';
const {spawn} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const out = process.env.MKV_BROWSER_REPORT;
if (out) fs.mkdirSync(out,{recursive:true});

module.exports = function teacherBrowser(scenario){
  const python = process.env.MKV_QA_PYTHON || process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const fixture = spawn(python, ['-B','-X','utf8','-u','tests/manual_camera_browser_fixture.py'],
    {cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stderr='';
  fixture.stderr.on('data', chunk => {stderr+=chunk;});
  let browser, page;
  const connection = new Promise((resolve,reject)=>{
    let output='';
    const timer=setTimeout(()=>reject(new Error('Fixture startup timeout: '+stderr)),30000);
    fixture.stdout.on('data', chunk=>{
      output+=chunk;
      const line=output.split('\n').find(line=>line.startsWith('{'));
      if(line){clearTimeout(timer);try{resolve(JSON.parse(line));}catch(error){reject(error);}}
    });
    fixture.on('exit',code=>{clearTimeout(timer);if(code)reject(new Error('Fixture failed '+stderr));});
  });

  async function run(){
    const info=await connection;
    browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined)});
    const context=await browser.newContext({viewport:{width:1366,height:768},ignoreHTTPSErrors:true,acceptDownloads:true});
    page=await context.newPage();
    const assets=[];
    const required=req=>['script','stylesheet'].includes(req.resourceType());
    page.on('requestfailed',req=>{
      if(required(req))assets.push([new URL(req.url()).pathname,req.failure()?.errorText]);
    });
    page.on('response',response=>{
      if(required(response.request()) && response.status()>=400)
        assets.push([new URL(response.url()).pathname,response.status()]);
    });
    await scenario({info,context,page,out});
    if(assets.length)throw Error('Missing panel assets: '+JSON.stringify(assets));
  }

  return run().catch(async error=>{
    console.error(error);
    if(out && page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
    if(page)console.error((await page.locator('body').innerText()).slice(0,800));
    if (stderr.includes('Traceback')) console.error(stderr.slice(-1200));
    process.exitCode=1;
  }).finally(async()=>{
    if(browser)await browser.close();
    fixture.stdin.end('\n');
    const timeout=setTimeout(()=>fixture.kill(),8000);
    if(fixture.exitCode===null)await new Promise(resolve=>fixture.once('exit',resolve));
    clearTimeout(timeout);
  });
};
