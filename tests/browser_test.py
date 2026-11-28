"""Optional Chromium integration tests. All douban URLs are intercepted locally;
no live login, network search, or real writes. Requires Python playwright + Chromium.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import tempfile, os, json, re
ROOT=Path(__file__).resolve().parents[1]
CHROMIUM=os.environ.get('CHROMIUM','/usr/bin/chromium')
fixture=json.loads((ROOT/'examples/fixture.json').read_text())
real=fixture[1]['expected']; other='37039475'; target='42'
checks=[]
def passed(name): checks.append(name);print('PASS',name,flush=True)
def run():
 with sync_playwright() as pw, tempfile.TemporaryDirectory() as profile:
  ctx=pw.chromium.launch_persistent_context(profile,executable_path=CHROMIUM,headless=True,ignore_default_args=['--disable-extensions'],args=['--no-sandbox','--disable-features=DisableLoadExtensionCommandLineSwitch',f'--disable-extensions-except={ROOT}',f'--load-extension={ROOT}'])
  sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker',timeout=15000)
  eid=sw.url.split('/')[2];p=ctx.new_page();p.on('dialog',lambda d:d.accept());p.goto(f'chrome-extension://{eid}/index.html');expect(p.locator('#status')).to_have_text('准备就绪',timeout=10000);passed('MV3 extension loads with no build step')
  p.locator('#text').fill('1. Charli XCX — BRAT (2024) | source note');p.locator('#parse').click();expect(p.locator('#rows .row')).to_have_count(1);p.locator('#target').fill(target)
  members=set();submits=[];notes=[];nav='<div id="db-global-nav"><a href="https://www.douban.com/people/mock-user/">我的豆瓣</a></div>'
  def route(r):
   url=r.request.url
   if r.request.resource_type!='document' and '/mock-submit' not in url:
    r.fulfill(status=204,body='');return
   if '/mock-submit' in url:
    from urllib.parse import urlparse,parse_qs
    q=parse_qs(urlparse(url).query);submits.append(q['id'][0]);members.add(q['id'][0]);notes.append(q.get('comment',[''])[0]);r.fulfill(status=200,body='ok');return
   if 'search.douban.com' in url:
    body=f'<div id="root"><div class="item-root"><a href="https://music.douban.com/subject/{real}/">Brat</a></div><div class="item-root"><a href="https://music.douban.com/subject/{other}/">Remix</a></div></div>'
   elif '/doulist/' in url:
    body=f'<div id="content"><h1>Mock target</h1><a href="/doulist/{target}/">全部({len(members)})</a>'+''.join(f'<div class="doulist-item"><div class="title"><a href="https://music.douban.com/subject/{i}/">Brat</a></div></div>' for i in members)+'</div>'
   elif '/subject/' in url:
    id=re.search(r'/subject/(\d+)',url).group(1);title='Brat' if id==real else "Brat and it's completely different but also still brat"
    body=f'''<div id="content"><h1>{title}</h1><div id="info"><span class="pl">表演者:</span> <a>Charli XCX</a><br><span class="pl">专辑类型:</span> 专辑<br><span class="pl">介质:</span> 数字(Digital)<br><span class="pl">发行时间:</span> 2024-06-07<br></div><button id="open" onclick="document.getElementById('dui-dialog1').hidden=false">加入豆列</button><div id="dui-dialog1" hidden><form onsubmit="event.preventDefault();fetch('/mock-submit?id={id}&comment='+encodeURIComponent(this.comment.value));this.closest('div').hidden=true"><label><input type="radio" name="dl_id" value="{target}">Mock target</label><textarea name="comment" maxlength="500"></textarea><button type="submit">确定</button></form></div></div>'''
   else:body='<div>Unrecognized</div>'
   r.fulfill(status=200,content_type='text/html; charset=utf-8',body='<!doctype html><html><head><title>Local mock</title></head><body>'+nav+body+'</body></html>')
  ctx.route('https://*.douban.com/**',route)
  p.locator('#search').click();expect(p.locator('#status')).to_have_text('搜索结束，请复核候选',timeout=90000);expect(p.locator('#rows a',has_text='打开已选豆瓣条目')).to_have_count(1);passed('browser adapter search + detail DOM extraction on intercepted HTML')
  p.locator('#diagnose').click();expect(p.locator('#status')).to_contain_text('结构可识别',timeout=90000);p.locator('#plan').click();expect(p.locator('#queue .queue-item')).to_have_count(1);p.locator('#silentAccount').fill('mock-user');p.locator('#silentConfirmed').check();p.locator('#run').click();expect(p.locator('#status')).to_contain_text('单条试运行结束',timeout=120000);assert submits==[real],submits;assert '#1' in notes[0] and 'source note' in notes[0];passed('native-form mock submit + independent member check + note payload')
  p.locator('#verify').click();expect(p.locator('#status')).to_have_text('添加时间序列一致；备注可能未核验',timeout=90000);assert len(submits)==1;passed('read-only verification does not send another write')
  p.screenshot(path=str(ROOT/'docs'/'browser-screenshot.png'),full_page=False);ctx.close()
if __name__=='__main__':
 run();print(f'{len(checks)} browser checks passed (mock only).')
