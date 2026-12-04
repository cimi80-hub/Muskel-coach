#!/usr/bin/env python3
"""Echter Mail-Empfang an einem eigenen Testpostfach außerhalb von netcup (mail.tm) + Links in der App öffnen.
Umgebung: APP (URL der zu testenden App), API (Server), ADMIN_KEY, EXPECT_LINK (Präfix der Links), OUT_JSON (optional)
Registriert ausschließlich das eigene Test-Postfach und löscht Konto und Postfach am Ende."""
import os, re, sys, json, time, urllib.request
sys.path.insert(0, os.path.dirname(__file__)); import mailtm
from playwright.sync_api import sync_playwright
APP=os.environ['APP']; API=os.environ['API'].rstrip('/'); ADMIN=os.environ['ADMIN_KEY']; EXPECT=os.environ['EXPECT_LINK']
R=[]
def ok(n,c,i=''): R.append((n,bool(c))); print(('✅' if c else '❌'),n,'' if c else str(i)[:300]); sys.stdout.flush()
def admin(method,path,body=None):
    rq=urllib.request.Request(API+path,data=json.dumps(body).encode() if body is not None else None,headers={'Content-Type':'application/json','Authorization':'Bearer '+ADMIN,'User-Agent':'Mozilla/5.0 (DrMuskelCoach-E2E)'},method=method)
    try:
        with urllib.request.urlopen(rq,timeout=30) as r: return json.loads(r.read())
    except urllib.error.HTTPError as e: return {'ok':False,'status':e.code}
box=mailtm.create(); EM=box['address']; PW='Ext-Test-'+str(int(time.time())); PW2=PW+'-neu'; acc_id=None
print('Externes Testpostfach angelegt (Domain', box['domain']+')')
try:
  with sync_playwright() as p:
    b=p.chromium.launch(channel=os.environ.get('PW_CHANNEL') or None, executable_path=os.environ.get('CHROME') or None)
    c=b.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,timezone_id='Europe/Berlin',locale='de-DE')
    init={'mc_seen_ver':'__','mc_trial_pop':time.strftime('%a %b %d %Y'),'mc_inst_pop':str(int(time.time()*1000)),'mc_lang':'de'}
    if os.environ.get('API_OVERRIDE'): init['mc_api_test']=API
    c.add_init_script("(()=>{ if(sessionStorage.getItem('__i')) return; sessionStorage.setItem('__i','1'); const L=%s; for(const k in L) localStorage.setItem(k,L[k]); })()"%json.dumps(init))
    pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e))); pg.set_default_timeout(15000)
    def settle(ms=2500):
      pg.wait_for_timeout(ms); pg.evaluate("(()=>{for(const id of ['wnPop','instPop']){const w=document.getElementById(id); if(w) w.classList.remove('on');} try{localStorage.setItem('mc_seen_ver',APP_VERSION)}catch(e){} })()")
    pg.goto(APP); settle(3000); pg.goto(APP); settle(2000)
    ok('App lädt, Registrierung offen', pg.evaluate("(()=>{try{return JSON.parse(localStorage.getItem('mc_lic')||'{}').accounts===true}catch(e){return false}})()"))
    pg.evaluate("ACCT.open('reg')"); pg.fill('#acMail',EM); pg.fill('#acPw',PW); pg.click('#acGo'); pg.wait_for_timeout(4000)
    ok('Registrierung mit externem Postfach', 'Fast geschafft' in pg.inner_text('.acbox'), pg.inner_text('.acbox'))
    a=pg.evaluate("ACCT.get()"); acc_id=a and a.get('id')
    pg.click('#acOk')
    m=mailtm.wait(box,r'(?i)best(ä|a)tig'); ok('Bestätigungsmail kommt im externen Postfach an', m, 'keine Mail in 4 Min.')
    link=re.search(r'(https?://\S+?[?&]verify=[\w-]{40,60})',m['text']).group(1) if m else ''
    ok('Absender muskel.coach@cimi3.de', m and m['from']=='muskel.coach@cimi3.de', m and m['from'])
    ok('Bestätigungslink zeigt auf die richtige Umgebung', link.startswith(EXPECT), link[:60])
    pg.goto(link); settle(4000)
    ok('Link in der App: Bestätigung + Glückwunsch mit Datum', pg.query_selector('.confpop') is not None and re.search(r'0?3\.12\.2027',pg.inner_text('.confpop')), pg.inner_text('body')[:200])
    if pg.query_selector('.confpop'): pg.click('.confpop button'); settle(1500)
    pg.evaluate("ACCT.open('forgot')"); pg.fill('#acMail',EM); pg.click('#acGo'); pg.wait_for_timeout(2500)
    m2=mailtm.wait(box,r'(?i)passwort'); ok('Reset-Mail kommt im externen Postfach an', m2, 'keine Mail')
    link2=re.search(r'(https?://\S+?[?&]reset=[\w-]{40,60})',m2['text']).group(1) if m2 else ''
    ok('Reset-Link zeigt auf die richtige Umgebung', link2.startswith(EXPECT), link2[:60])
    pg.goto(link2); settle(3000)
    pg.fill('#acPw1',PW2); pg.fill('#acPw2',PW2); pg.click('#acGo'); pg.wait_for_timeout(3000)
    ok('Neues Passwort über den Link gesetzt, angemeldet', pg.evaluate("!!ACCT.get()&&ACCT.get().v===1"), pg.evaluate("JSON.stringify(ACCT.get())"))
    c2=b.new_context(); pg2=c2.new_page()
    rq=urllib.request.Request(API+'/auth/login',data=json.dumps({'email':EM,'password':PW2}).encode(),headers={'Content-Type':'application/json','User-Agent':'Mozilla/5.0 (DrMuskelCoach-E2E)'},method='POST')
    try: j=json.load(urllib.request.urlopen(rq,timeout=30))
    except urllib.error.HTTPError as e: j={'ok':False,'status':e.code}
    ok('Anmeldung mit neuem Passwort (zweites Gerät) + Lizenz', j.get('ok') and j['account']['license_until'], j)
    ok('Keine JavaScript-Fehler', not errs, errs[:3])
    b.close()
finally:
  if acc_id:
    d=admin('POST','/admin/accounts/'+acc_id,{'action':'delete'}); print('Testkonto gelöscht:', d.get('ok'))
  mailtm.delete(box)
n=sum(c for _,c in R); print(f'\n{n}/{len(R)} Tests bestanden'); sys.exit(0 if n==len(R) and R else 1)
