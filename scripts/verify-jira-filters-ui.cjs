// Actual filter renderer and date enhancement, with synthetic data and no network.
const {chromium}=require('playwright'),fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert');
(async()=>{
 const browser=await chromium.launch({headless:true}),page=await browser.newPage();page.on('pageerror',e=>console.error(e));
 const src=fs.readFileSync('resources/jira-workspace.js','utf8'),main=fs.readFileSync('main.js','utf8');
 const helpers=src.slice(src.indexOf('function jiraButton('),src.indexOf('function jiraMentionEscape('));
 const draw=src.slice(src.indexOf('  drawComments(){'),src.indexOf('  translationKey(){'));
 const start=main.indexOf('function installDateTimeNowControls('),end=main.indexOf('\nfunction ',start+10);
 await page.setContent('<main class="modal snm-jira-modal"><section class="snm-jira-scroll" id="body"></section></main>');
 await page.addStyleTag({content:fs.readFileSync('styles.css','utf8')});
 await page.addStyleTag({content:'body{margin:16px;font:14px "Malgun Gothic",sans-serif;background:#faf6e6;--font-ui-small:14px;--font-ui-smaller:12px;--text-muted:#666}.modal{width:auto;max-width:none}.snm-jira-scroll{overflow:visible}input,select,button{font:inherit;padding:6px 10px;border:1px solid #ccc;border-radius:5px;background:white;box-sizing:border-box}button{height:34px}'});
 await page.addScriptTag({content:`HTMLElement.prototype.createEl=function(tag,o={}){const e=document.createElement(tag);if(o.text)e.textContent=o.text;if(o.cls)e.className=o.cls;if(o.value!==undefined)e.value=o.value;for(const [k,v]of Object.entries(o.attr||{}))e.setAttribute(k,v);this.append(e);return e};HTMLElement.prototype.createDiv=function(o){return this.createEl('div',o)};HTMLElement.prototype.createSpan=function(o){return this.createEl('span',o)};
 function localIsoDateTime(){return '2026-11-17T12:30:00'}
 ${helpers}
 ${main.slice(start,end)}
 const view={${draw},body:document.querySelector('#body'),bundle:{root:{key:'EXAMPLE-1'},issues:[{key:'EXAMPLE-1'}]},openComposer(event){window.newTarget=event.issueKey},filter:{query:'',sort:'desc',language:'original',from:'',to:''},page:0,drawEventList(){},requestVisibleTranslations(){},draw(){this.body.replaceChildren();this.drawComments()}};view.draw();installDateTimeNowControls(document);window.view=view;`});
 await page.getByText('기간 필터 (선택)',{exact:true}).click();
 await page.getByRole('button',{name:'시작일 · 현재 시간',exact:true}).waitFor();
 await page.getByRole('button',{name:'새 댓글 작성',exact:true}).click();assert.equal(await page.evaluate(()=>window.newTarget),'EXAMPLE-1');
 const out=path.join(os.tmpdir(),'snm-jira-filters-qa');fs.mkdirSync(out,{recursive:true});
 for(const [w,h]of [[1722,930],[800,700],[480,720],[320,720]]){await page.setViewportSize({width:w,height:h});
  const result=await page.evaluate(()=>{const inputs=[...document.querySelectorAll('input[type=date]')];const select=document.querySelector('select');const c=document.createElement('canvas').getContext('2d');c.font=getComputedStyle(select).font;return {widths:inputs.map(e=>e.getBoundingClientRect().width),text:c.measureText(select.selectedOptions[0].textContent).width,select:select.clientWidth,overflow:document.documentElement.scrollWidth>innerWidth,overlap:inputs.some(e=>{const b=e.nextElementSibling;return b&&e.getBoundingClientRect().right>b.getBoundingClientRect().left+1})}});
  assert(result.widths.every(n=>n>=170),JSON.stringify(result));assert(result.select>result.text+32,JSON.stringify(result));assert(!result.overflow&&!result.overlap,JSON.stringify(result));await page.screenshot({path:path.join(out,w+'.png'),fullPage:true});
 }
 await page.getByLabel('시작일',{exact:true}).fill('2026-11-01');assert.equal(await page.evaluate(()=>view.filter.from),'2026-11-01');
 await page.getByRole('button',{name:'종료일 · 현재 시간',exact:true}).click();assert.equal(await page.evaluate(()=>view.filter.to),'2026-11-17');
 await page.getByRole('button',{name:'기간 지우기',exact:true}).click();assert.equal(await page.evaluate(()=>view.filter.from+view.filter.to),'');
 const tableCode=src.slice(src.indexOf('function jiraSafeLink'),src.indexOf('function jiraNormalizeIssue'));
 await page.addScriptTag({content:tableCode});
 const markdown=await page.evaluate(()=>jiraMarkdown('<table><tbody>'+['Development','Test Case','Pair Test','DS','Testing','IT','QA','Target QA Date'].map(v=>'<tr>'+[v,'Person A','23-Nov-2026','27-Nov-2026'].map(c=>'<td><p>'+c+'</p></td>').join('')+'</tr>').join('')+'</tbody></table>'));
 const {marked}=await import('marked');await page.setContent('<main>'+marked.parse(markdown)+'</main>');
 assert.equal(await page.locator('tbody tr').count(),8);assert.equal(await page.locator('tbody td').count(),32);assert.equal(await page.locator('tbody td').first().textContent(),'Development');
 await page.addStyleTag({content:'body{font:14px sans-serif;background:#faf6e6;padding:16px}table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:10px}'});await page.setViewportSize({width:800,height:700});await page.screenshot({path:path.join(out,'table.png')});
 console.log('Jira filters passed at 1722/800/480/320px, readable dates/options, no overlap, date filtering/today/clear. '+out);await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
