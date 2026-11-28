"""Ordinary Chromium test with mock Chrome storage and local DOM fixtures; no extension install or Douban calls."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from threading import Thread
import os
ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
 def log_message(self,*a): pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(ROOT)))
Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
count=0
def check(name):
 global count
 count+=1;print('PASS',name,flush=True)
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
 c=b.new_context();c.add_init_script('''Object.defineProperty(window,'chrome',{value:{runtime:{getURL:p=>new URL(p,location.origin).href},storage:{local:{get:async k=>Object.fromEntries((Array.isArray(k)?k:[k]).map(key=>[key,JSON.parse(localStorage.getItem(key)||'null')])),set:async obj=>{for(const [k,v] of Object.entries(obj))localStorage.setItem(k,JSON.stringify(v));}}}}});''')
 p=c.new_page();p.on('dialog',lambda d:d.accept());p.goto(url+'/index.html');expect(p.locator('#parse')).to_be_visible();check('workbench UI initializes cleanly')
 p.locator('#text').fill('1. Charli XCX — BRAT (2024)\n2. Cindy Lee — Diamond Jubilee (2024)');p.locator('#parse').click();expect(p.locator('#rows .row')).to_have_count(2);check('parses ranking lines into review table')
 second=c.new_page();second.goto(p.url);expect(second.locator('#status')).to_contain_text('另一个豆列工坊窗口');second.close();check('real Web Locks prevents concurrent workbench')
 p.screenshot(path=str(ROOT/'docs'/'ui-preview.png'),full_page=False)
 # Run actual production DOM inspection function on local, fabricated markup; no network requests.
 q=c.new_page();q.goto(url+'/index.html');q.evaluate('''async()=>{const {inspectPage}=await import('/src/site.js');window.probe=(op,args,href)=>new Function('location','return ('+inspectPage.toString()+')')(new URL(href))(op,args);}''')
 nav='<div id="db-global-nav"><div class="top-nav-info"><a href="https://www.douban.com/people/test/">用户</a></div></div>'
 base='https://music.douban.com/subject/36792214/'
 def probe(html,op,args,href=base):
  q.evaluate('(html)=>{document.body.innerHTML=html;document.title="Fixture"}',html)
  return q.evaluate('([op,args,href])=>probe(op,args,href)',[op,args,href])
 detail='<div id="content"><h1>Brat</h1><div id="info"><span class="pl">表演者:</span> Charli XCX<br><span class="pl">发行时间:</span> 2024-06-07<br><span class="pl">专辑类型:</span> 专辑<br><span class="pl">介质:</span> CD<br></div></div>'
 x=probe(detail,'detail',{'id':'36792214'});assert x['artist']=='Charli XCX' and x['year']=='2024' and x['title']=='Brat';check('detail metadata extraction')
 vgroup='https://music.douban.com/albums/107254'
 vers='<div id="content"><h1>七里香 的全部版本</h1><div class="article"><ul><li><a href="https://music.douban.com/subject/1401853/">七里香</a><p>周杰伦 / 2004 / 专辑 / CD</p><p>9.2 （181287 人评价）</p></li><li><a href="https://music.douban.com/subject/19981142/">七里香</a><p>周杰倫 / 2004 / 专辑 / CD+DVD</p><p>9.5 （28252 人评价）</p></li></ul></div></div>'
 x=probe(vers,'versions',{'group':vgroup,'seed':'1401853'},vgroup);assert x['complete'] and x['items'][0]['groupRatingCount']==181287;check('version summary counts associated with correct ID')
 x=probe('<div id="root"><div class="item-root"><a href="'+base+'">Brat</a></div></div>','search',{},'https://search.douban.com/music/subject_search');assert x['ids']==['36792214'];check('search extracts actual URL pattern')
 x=probe(nav+'<div id="content"><h1>测试</h1><span>全部(1)</span><div class="doulist-item"><div class="title"><a href="'+base+'">Brat</a></div></div></div>','list',{'target':'42'},'https://www.douban.com/doulist/42/');assert x['ids']==['36792214'] and x['owner']=='test' and x['count']==1 and x['recognized'];check('list membership and identity extraction')
 form=nav+'''<div id="dui-dialog1"><form onsubmit="event.preventDefault();window.writes=(window.writes||0)+1;window.saved=this.comment.value"><label><input type="radio" name="dl_id" value="42">目标</label><textarea name="comment"></textarea><button type="submit">确定</button></form></div>'''
 a={'id':'36792214','owner':'test','target':'42','note':'#2 | Charli XCX — Brat','commit':False};assert probe(form,'dialog',a)['ready'];assert not q.evaluate('window.writes||0');a['commit']=True;assert q.evaluate('([a,h])=>probe("dialog",a,h)',[a,base])['submitted'];assert q.evaluate('window.writes')==1 and q.evaluate('window.saved')==a['note'];check('native-style mock form dry inspection then exactly one click and note')
 broadcast=form.replace('<textarea', '<label><input type="checkbox" checked>同步到动态</label><textarea')
 before=q.evaluate('window.writes||0');x=probe(broadcast,'dialog',a);assert x['code']=='silent' and q.evaluate('window.writes||0')==before;check('explicit broadcast checkbox enabled blocks before submit (synthetic DOM)')
 off=broadcast.replace(' checked','');a['commit']=False;assert probe(off,'dialog',a)['ready'];a['commit']=True;assert q.evaluate('([a,h])=>probe("dialog",a,h)',[a,base])['submitted'];check('unchecked explicit broadcast checkbox not toggled (synthetic DOM)')
 a['owner']='wrong';assert 'error' in probe(form,'dialog',a);assert q.evaluate('window.writes')==before+1;check('account mismatch refuses submit')
 assert 'error' in probe('<input name="captcha">','detail',{'id':'36792214'});check('captcha detection blocks inspection')
 assert probe(nav+'<div id="content"><h1>测试</h1></div>','list',{'target':'42'},'https://www.douban.com/doulist/42/')['recognized']==False;check('unknown list DOM not recognized')
 b.close()
server.shutdown();print(f'{count} local browser checks passed; no real writes or extension installation.')
