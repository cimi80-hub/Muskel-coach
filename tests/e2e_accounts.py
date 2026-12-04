#!/usr/bin/env python3
"""End-to-End-Test Konten & Lizenzen. Lokal (Mail-Attrappe) oder gegen den Testserver (echtes Postfach via IMAP).
Umgebung: BASE, ADMIN_KEY, STRIPE_WHSEC, MAILBOX=mock|imap, IMAP_HOST/IMAP_USER/IMAP_PASS, ORIGIN
Schickt niemals Mails an echte Kunden: alle Test-Konten nutzen @example.invalid bzw. der Testserver leitet alles ins Testpostfach um."""
import os, sys, json, time, hmac, hashlib, re, email, imaplib, urllib.request, urllib.error, random, string
from email.header import decode_header
BASE=os.environ.get('BASE','http://localhost:8787').rstrip('/')
ADMIN=os.environ['ADMIN_KEY']; WHSEC=os.environ.get('STRIPE_WHSEC','')
MAILBOX=os.environ.get('MAILBOX','mock'); ORIGIN=os.environ.get('ORIGIN','https://cimi80-hub.github.io')
MAILDEP=lambda n: n in {'Bestätigungsmail verschickt','Erneuter Versand sofort danach gedrosselt','Bestätigungsmail im Postfach angekommen','Einmal-Link in der Mail','Link nur einmal nutzbar (zweimal → bereits bestätigt, keine 2. Vergabe)','Aktivierungsmail mit Datum angekommen','Reset-Mail angekommen','Neues Passwort gesetzt','Reset meldet alte Sitzungen ab','Reset-Link nur einmal','Anmeldung mit neuem Passwort','Lizenz nach Reset erhalten','Englische Bestätigungsmail','Zahlungsbestätigung per Mail','Ablauf-Erinnerung läuft','Erinnerungsmail „endet am“','Erinnerung nicht doppelt','Registrierung öffnen (Admin, nur mit Mailversand)'}
RUN=''.join(random.choice(string.ascii_lowercase+string.digits) for _ in range(6))
results=[]
SKIPPED=[]
def skip(name): SKIPPED.append(name); print('⏭️ ',name,'(übersprungen: Mailversand nicht eingerichtet)')
def ok(name,cond,info=''):
    if MAILBOX=='none' and MAILDEP(name): return skip(name)
    results.append((name,bool(cond))); print(('✅' if cond else '❌'),name,('' if cond else info)); sys.stdout.flush()
def call(method,path,body=None,token=None,admin=False,headers=None,raw=None):
    h={'Content-Type':'application/json','Origin':ORIGIN,'User-Agent':'Mozilla/5.0 (DrMuskelCoach-E2E)'}
    if token: h['Authorization']='Bearer '+token
    if admin: h['Authorization']='Bearer '+ADMIN
    h.update(headers or {})
    data=raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    rq=urllib.request.Request(BASE+path,data=data,headers=h,method=method)
    try:
        with urllib.request.urlopen(rq,timeout=40) as r: t=r.read(); st=r.status; ct=r.headers.get('content-type','')
    except urllib.error.HTTPError as e: t=e.read(); st=e.code; ct=e.headers.get('content-type','')
    if 'json' in ct:
        try: return st,json.loads(t)
        except Exception: return st,{'raw':t.decode()[:300]}
    return st,t.decode('utf-8','replace')

def dh(s):
    out=''
    for part,cs in decode_header(s or ''): out+=part.decode(cs or 'utf-8') if isinstance(part,bytes) else part
    return out
def body_text(m):
    for p in m.walk():
        if p.get_content_type()=='text/plain': return p.get_payload(decode=True).decode('utf-8')
    return ''
SEEN=set()
def mails_mock():
    with urllib.request.urlopen(BASE+'/__mails') as r: arr=json.loads(r.read())
    out=[]
    for i,x in enumerate(arr):
        m=email.message_from_string(x['data']); out.append((('mock',i),dh(m['Subject']),body_text(m),m['To'],x))
    return out
def imap_conn():
    M=imaplib.IMAP4_SSL(os.environ.get('IMAP_HOST','mxf929.netcup.net'),993)
    M.login(os.environ['IMAP_USER'],os.environ['IMAP_PASS']); M.select('INBOX'); return M
def mails_imap():
    M=imap_conn(); typ,d=M.search(None,'ALL'); out=[]
    for num in d[0].split()[-40:]:
        typ,md=M.fetch(num,'(BODY.PEEK[])'); m=email.message_from_bytes(md[0][1])
        subj=dh(m['Subject'])
        if '[TEST' not in subj: continue
        out.append((('imap',m['Message-ID']),subj,body_text(m),m['To'],None))
    M.logout(); return out
def imap_cleanup():
    """Entfernt nur die Testmails dieses Laufs (Betreff „[TEST → mc-test-RUN…“) aus dem Testpostfach."""
    try:
        M=imap_conn(); typ,d=M.search(None,'ALL'); n=0
        for num in d[0].split()[-80:]:
            typ,md=M.fetch(num,'(BODY.PEEK[HEADER.FIELDS (SUBJECT)])'); subj=dh(email.message_from_bytes(md[0][1])['Subject'])
            if '[TEST' in subj and 'mc-test-'+RUN in subj: M.store(num,'+FLAGS','\\Deleted'); n+=1
        M.expunge(); M.logout(); print('Testpostfach aufgeräumt:',n,'Testmails dieses Laufs gelöscht')
    except Exception as e: print('Aufräumen nicht möglich:',e)
def wait_mail(addr,kind_re,timeout=None):
    if MAILBOX=='none': return None
    timeout=timeout or (5 if MAILBOX=='mock' else 240); t0=time.time()
    while time.time()-t0<timeout:
        for key,subj,txt,to,x in (mails_mock() if MAILBOX=='mock' else mails_imap()):
            if key in SEEN: continue
            target = (addr in subj) if MAILBOX=='imap' else (addr in (to or ''))
            if target and re.search(kind_re,subj+'\n'+txt):
                SEEN.add(key); return subj,txt,x
        time.sleep(1 if MAILBOX=='mock' else 8)
    return None
def link_token(txt,param):
    m=re.search(r'[?&]'+param+r'=([A-Za-z0-9_-]{40,60})',txt); return m and m.group(1)
def stripe_post(obj_type,obj,evid=None,secret=None,ts=None,livemode=False):
    ev={'id':evid or 'evt_test_'+RUN+str(random.randint(1000,9999)),'type':obj_type,'livemode':livemode,'data':{'object':obj}}
    raw=json.dumps(ev).encode(); t=ts or int(time.time())
    sig=hmac.new((secret or WHSEC).encode(),(str(t)+'.').encode()+raw,hashlib.sha256).hexdigest()
    return call('POST','/stripe/webhook',raw=raw,headers={'Stripe-Signature':'t=%d,v1=%s'%(t,sig)}),ev['id']
def mode(m):
    st,j=call('POST','/admin/license-mode',{'mode':m},admin=True); return st==200 and j.get('mode')==m

addr=lambda n: (f'mc-test-{RUN}-{n}@example.invalid')
PW='Testpasswort-'+RUN

# --- 0. Grundlagen & Admin-Schutz
st,j=call('GET','/license-mode'); ok('Lizenzmodus abrufbar',st==200 and j.get('mode') in ('free','sale'),j)
start_mode=j.get('mode')
st,_=call('GET','/admin/accounts'); ok('Admin ohne Schlüssel → 401',st==401,st)
st,_=call('GET','/admin/accounts',headers={'Authorization':'Bearer falsch-falsch-falsch'}); ok('Admin mit falschem Schlüssel → 401',st==401,st)
st,_=call('POST','/admin/license-mode',{'mode':'sale'}); ok('Modus-Schalter ohne Schlüssel gesperrt',st==401,st)
ok('Modus auf kostenlos (Vorbereitung)',mode('free'))
st,j=call('POST','/admin/accounts-open',{'open':False},admin=True); ok('Registrierung schließen (Admin)',st==200 and j.get('accounts') is False,j)
st,j=call('POST','/auth/register',{'email':addr('zu'),'password':PW}); ok('Geschlossen: keine Registrierung möglich',st==503 and j.get('error')=='closed',j)
st,j=call('GET','/license-mode'); ok('Geschlossen: App sieht accounts=false',j.get('accounts') is False,j)
st,j=call('POST','/admin/accounts-open',{'open':True},admin=True); ok('Registrierung öffnen (Admin, nur mit Mailversand)',st==200 and j.get('accounts') is True,j)

# --- 1. Registrierung in der Gratisaktion
st,j=call('POST','/auth/register',{'email':addr('a').upper(),'password':PW,'lang':'de'})
ok('Registrierung (kostenlos-Modus)',st==200 and j.get('ok') and j['account']['promo'] and not j['account']['verified'],j)
ok('Kostenlos-Modus: keine Testphase gestartet (kommt über die Aktion)',j.get('account',{}).get('trial_start') is None,j)
tokA=j.get('token'); accA=j.get('account',{}).get('id')
ok('Bestätigungsmail verschickt',j.get('mail')=='sent',j.get('mail'))
if j.get('mail')!='sent' and accA:
    _st,_d=call('GET','/admin/accounts/'+accA,admin=True); print('   Mail-Protokoll:',[(m['kind'],m['ok'],m['err']) for m in (_d.get('mails') or [])][:3])
st,j=call('POST','/auth/register',{'email':addr('a'),'password':PW}); ok('Doppelte Registrierung abgelehnt',st==409,j)
st,j=call('POST','/auth/register',{'email':'kein-mail','password':PW}); ok('Ungültige E-Mail abgelehnt',st==400,j)
st,j=call('POST','/auth/register',{'email':addr('x'),'password':'kurz'}); ok('Zu kurzes Passwort abgelehnt',st==400,j)
st,j=call('GET','/auth/me',token=tokA); ok('Unbestätigt: keine Lizenz',st==200 and not j['account']['license_until'],j)
st,j=call('POST','/auth/resend',token=tokA); ok('Erneuter Versand sofort danach gedrosselt',st==429 and j.get('error') in ('mail_wait','mail_limit'),j)
m=wait_mail(addr('a'),r'(?i)best(ä|a)tig|confirm'); ok('Bestätigungsmail im Postfach angekommen',m,'keine Mail')
vt=link_token(m[1],'verify') if m else None; ok('Einmal-Link in der Mail',vt)
st,j=call('POST','/auth/verify',{'token':'x'*43}); ok('Falscher Bestätigungscode abgelehnt',st==400,j)
if MAILBOX=='none':
    st,j=call('POST','/admin/accounts/'+accA,{'action':'verify'},admin=True); st,j=call('GET','/auth/me',token=tokA); j={'granted':j['account']['license_until'],'account':j['account']}
else:
    st,j=call('POST','/auth/verify',{'token':vt}); 
promo_until=j.get('account',{}).get('promo_until')
ok('Bestätigung → Vollversion bis 03.12.2027 (ohne Mail: per Admin bestätigt)' if MAILBOX=='none' else 'Bestätigung → Vollversion bis 03.12.2027',st==200 and j.get('granted')==promo_until and j['account']['license_until']==promo_until and j['account']['verified'],j)
ok('Ablaufdatum = 03.12.2027 (Europe/Berlin)',promo_until==1827874800000,promo_until)
if MAILBOX!='none': st,j=call('POST','/auth/verify',{'token':vt})
ok('Link nur einmal nutzbar (zweimal → bereits bestätigt, keine 2. Vergabe)',st==200 and j.get('already') and not j.get('granted'),j)
m=wait_mail(addr('a'),r'03\.12\.2027'); ok('Aktivierungsmail mit Datum angekommen',m,'keine Mail')
st,j=call('POST','/admin/accounts/'+accA,{'action':'verify'},admin=True); ok('Keine doppelte Aktionslizenz (Admin-Bestätigung erneut)',st==200 and not j.get('granted'),j)

# --- 2. Zweites Gerät
st,j=call('POST','/auth/login',{'email':addr('a'),'password':'falsch-falsch'}); ok('Falsches Passwort abgelehnt',st==401,j)
st,j=call('POST','/auth/login',{'email':addr('a'),'password':PW}); tokA2=j.get('token')
ok('Anmeldung auf zweitem Gerät',st==200 and tokA2 and tokA2!=tokA,j)
st,j=call('GET','/auth/me',token=tokA2); ok('Lizenz auf zweitem Gerät gültig',st==200 and j['account']['license_until']==promo_until,j)

# --- 3. Passwort-Reset
st,j=call('POST','/auth/forgot',{'email':addr('a')}); ok('Passwort vergessen angenommen',st==200 and j.get('ok'),j)
st,j=call('POST','/auth/forgot',{'email':addr('gibtsnicht')}); ok('Unbekannte Adresse: gleiche Antwort (kein Ausspähen)',st==200 and j.get('ok'),j)
m=wait_mail(addr('a'),r'(?i)passwort|password'); ok('Reset-Mail angekommen',m,'keine Mail')
rt=link_token(m[1],'reset') if m else None
PW2=PW+'-neu' if MAILBOX!='none' else PW
st,j=call('POST','/auth/reset',{'token':rt,'password':PW2}); tokA3=j.get('token')
ok('Neues Passwort gesetzt',st==200 and tokA3,j)
if MAILBOX=='none': tokA3=tokA2
st,j=call('GET','/auth/me',token=tokA2); ok('Reset meldet alte Sitzungen ab',st==401,j)
st,j=call('POST','/auth/reset',{'token':rt,'password':PW2+'x'}); ok('Reset-Link nur einmal',st==400,j)
st,j=call('POST','/auth/login',{'email':addr('a'),'password':PW2}); ok('Anmeldung mit neuem Passwort',st==200,j)
st,j=call('GET','/auth/me',token=tokA3); ok('Lizenz nach Reset erhalten',j.get('account',{}).get('license_until')==promo_until,j)

# --- 4. Verkaufsmodus
ok('Umschalten auf Verkaufsmodus',mode('sale'))
st,j=call('GET','/license-mode'); ok('Verkaufsmodus weltweit sichtbar + Startzeitpunkt',j.get('mode')=='sale' and j.get('sale_since'),j)
st,j=call('GET','/auth/me',token=tokA3); ok('Aktionslizenz bleibt im Verkaufsmodus gültig',j['account']['license_until']==promo_until,j)
# Umschalten liegt (simuliert) 5 Wochen zurück – die Testphase muss trotzdem mit der eigenen Registrierung beginnen
if os.environ.get('STAGING_CLOCK','1')=='1':
    st,j=call('POST','/admin/test/clock',{'sale_since':int((time.time()-35*86400)*1000)},admin=True); ok('Testuhr: Verkaufsmodus seit 5 Wochen',st==200 and j.get('sale_since'),j)
t_reg=time.time()*1000
st,j=call('POST','/auth/register',{'email':addr('b'),'password':PW,'lang':'en'}); tokB=j.get('token'); accB=j.get('account',{}).get('id')
ok('Registrierung im Verkaufsmodus: keine Aktion',st==200 and not j['account']['promo'],j)
tu=j.get('account',{}).get('trial_until') or 0
ok('Anmeldung 5 Wochen nach Umschalten: volle 14 Tage ab eigener Registrierung',abs(tu-(t_reg+14*86400e3))<120e3,j)
trialB=j.get('account',{}).get('trial_start')
m=wait_mail(addr('b'),r'(?i)confirm'); vb=link_token(m[1],'verify') if m else None; ok('Englische Bestätigungsmail',m and 'Confirm' in m[0],m and m[0])
if MAILBOX=='none': call('POST','/admin/accounts/'+accB,{'action':'verify'},admin=True); st,j=call('GET','/auth/me',token=tokB); j={'granted':None,'account':j['account']}
else: st,j=call('POST','/auth/verify',{'token':vb}); ok('Bestätigt ohne Gratislizenz (Testphase 14 Tage in der App)',st==200 and not j.get('granted') and not j['account']['license_until'],j)
st,j=call('GET','/license-mode'); since=j.get('sale_since')
ok('Zurück auf kostenlos',mode('free')); ok('Erneut Verkaufsmodus',mode('sale'))
st,j=call('GET','/license-mode'); ok('Startzeitpunkt Verkaufsmodus bleibt erhalten',j.get('sale_since')==since,j)
st,j=call('GET','/auth/me',token=tokB); ok('Erneutes Umschalten startet keine neue Testphase',j['account']['trial_start']==trialB,j)
st,j=call('POST','/auth/login',{'email':addr('b'),'password':PW}); ok('Gerätewechsel/Neuinstallation: gleiche Testphase',st==200 and j['account']['trial_start']==trialB,j)
st,j=call('POST','/auth/register',{'email':addr('b2'),'password':PW,'trial_start':int((time.time()-10*86400)*1000)})
ok('Bestehende frühere Gerätetestphase wird übernommen (nicht verlängert)',st==200 and abs(j['account']['trial_until']-(time.time()*1000+4*86400e3))<120e3,j)
st,j=call('POST','/auth/trial',token=tokA3); ok('Aktionskonto im Verkaufsmodus: Lizenz bleibt, Testphase erst nach Bestätigung einmalig',st==200 and j['account']['license_until']==promo_until,j)
ts1=j['account']['trial_start']; st,j=call('POST','/auth/trial',token=tokA3); ok('Testphase eines Kontos wird nie neu gesetzt',j['account']['trial_start']==ts1,j)

# --- 5. Stripe (nur Testmodus, signierte Ereignisse)
sess={'id':'cs_test_'+RUN,'payment_status':'paid','client_reference_id':accB,'customer_details':{'email':addr('b')}}
(st,j),_=stripe_post('checkout.session.completed',sess,secret='whsec_falsch'); ok('Stripe: falsche Signatur abgelehnt',st==400,j)
(st,j),_=stripe_post('checkout.session.completed',sess,ts=int(time.time())-3600); ok('Stripe: altes Ereignis abgelehnt',st==400,j)
(st,j),_=stripe_post('checkout.session.completed',sess,livemode=True); ok('Stripe: Live-Ereignis im Test ignoriert',st==200 and j.get('ignored')=='livemode',j)
(st,j),eid=stripe_post('checkout.session.completed',sess); paid_until=j.get('until')
ok('Stripe-Testzahlung → Konto freigeschaltet (12 Monate)',st==200 and j.get('status')=='granted' and paid_until and paid_until>time.time()*1000+360*86400e3,j)
(st,j),_=stripe_post('checkout.session.completed',sess,evid=eid); ok('Stripe: gleiches Ereignis doppelt → keine Doppelvergabe',j.get('duplicate'),j)
(st,j),_=stripe_post('checkout.session.completed',sess); ok('Stripe: gleiche Zahlung neues Ereignis → keine Doppelvergabe',j.get('duplicate'),j)
(st,j),_=stripe_post('checkout.session.completed',{**sess,'id':'cs_test_x'+RUN,'client_reference_id':'MC-12345'}); ok('Stripe: nicht zuordenbare Zahlung wird vorgemerkt',j.get('status')=='unmatched',j)
st,j=call('GET','/auth/me',token=tokB); ok('Bezahlte Lizenz im Konto',j['account']['license_until']==paid_until and j['account']['license_kind']=='paid',j)
m=wait_mail(addr('b'),r'(?i)payment|zahlung'); ok('Zahlungsbestätigung per Mail',m,'keine Mail')

# --- 6. Ablauf
st,j=call('POST','/admin/accounts/'+accB,{'action':'grant','until':time.strftime('%Y-%m-%d',time.gmtime(time.time()+5*86400))},admin=True); ok('Admin: Ablaufdatum setzen',st==200 and j.get('ok'),j)
st,j=call('POST','/admin/run-reminders',{},admin=True); ok('Ablauf-Erinnerung läuft',st==200 and j.get('sent',0)>=1,j)
m=wait_mail(addr('b'),r'(?i)ends on|endet am')
if not m:
    _st,_d=call('GET','/admin/accounts/'+accB,admin=True); print('   Mail-Protokoll B:',[(x['kind'],x['ok'],x['err']) for x in (_d.get('mails') or [])][:6])
ok('Erinnerungsmail „endet am“',m,'keine Mail')
st,j=call('POST','/admin/run-reminders',{},admin=True); ok('Erinnerung nicht doppelt',j.get('sent')==0,j)
past=time.strftime('%Y-%m-%d',time.gmtime(time.time()-86400))
st,j=call('POST','/admin/accounts/'+accB,{'action':'grant','until':past},admin=True)
st,j=call('GET','/auth/me',token=tokB); ok('Abgelaufene Lizenz wird gemeldet',j['account']['license_until']<time.time()*1000,j)
st,j=call('POST','/admin/accounts/'+accB,{'action':'grant','months':3,'note':'Kulanz'},admin=True); ok('Admin: manuell verlängern (3 Monate)',st==200 and j.get('until')>time.time()*1000+80*86400e3,j)

# --- 7. Sperren
st,j=call('POST','/admin/accounts/'+accB,{'action':'block'},admin=True); ok('Admin: Konto sperren',st==200,j)
st,j=call('GET','/auth/me',token=tokB); ok('Gesperrt: Sitzung beendet',st==401,j)
st,j=call('POST','/auth/login',{'email':addr('b'),'password':PW}); ok('Gesperrt: keine Anmeldung',st==403,j)
st,j=call('POST','/admin/accounts/'+accB,{'action':'unblock'},admin=True); st,j=call('POST','/auth/login',{'email':addr('b'),'password':PW}); ok('Entsperren funktioniert',st==200,j)

# --- 8. Kundenverwaltung
st,j=call('GET','/admin/accounts?q=mc-test-'+RUN,admin=True); ok('Suche findet Testkonten',st==200 and j.get('total')>=2,j)
st,j=call('GET','/admin/accounts?f=promo&q='+RUN,admin=True); ok('Filter Aktion',st==200 and all(x['license_kind']=='promo' for x in j['items']) and j['total']>=1,j)
st,j=call('GET','/admin/accounts/'+accA,admin=True); ok('Kundendetails mit Verlauf',st==200 and any(e['kind']=='promo' for e in j['events']) and j['mails'],j)
st,t=call('GET','/admin/accounts.csv?q='+RUN,admin=True); ok('CSV-Export',st==200 and isinstance(t,str) and 'lizenz_bis' in t and addr('a') in t,str(t)[:200])
st,t=call('GET','/admin/accounts.csv'); ok('CSV ohne Schlüssel gesperrt',st==401,st)

# --- 8b. Passwort-Hash auf Cloudflare-Free (CPU-Grenze): mehrere Anmeldungen hintereinander
okc=0
for i in range(8):
    st,j=call('POST','/auth/login',{'email':addr('b'),'password':PW}); okc+= (st==200)
ok('8 Anmeldungen hintereinander ohne CPU-Abbruch',okc==8,okc)

# --- 9. Missbrauchsschutz Login
for i in range(5): call('POST','/auth/login',{'email':addr('a'),'password':'falsch'+str(i)})
st,j=call('POST','/auth/login',{'email':addr('a'),'password':PW2}); ok('Nach 5 Fehlversuchen 15 Min. gesperrt',st==429 and j.get('error')=='locked',j)

# --- 10. Löschen (Datenschutz)
st,j=call('POST','/admin/accounts/'+accB,{'action':'delete'},admin=True); ok('Admin: Konto löschen',st==200 and j.get('deleted')==accB,j)
st,j=call('GET','/auth/me',token=tokB); ok('Gelöschtes Konto: Sitzung ungültig',st==401,j)
st,j=call('GET','/admin/accounts/'+accB,admin=True); ok('Gelöschtes Konto nicht mehr auffindbar',st==404,j)

# Aufräumen: Modus zurück auf Ausgangslage (Testserver) – Live bleibt immer kostenlos
mode(os.environ.get('END_MODE', start_mode or 'free'))
if MAILBOX=='imap': imap_cleanup()
n_ok=sum(1 for _,c in results if c); print(f'\n{n_ok}/{len(results)} Tests bestanden'+(f', {len(SKIPPED)} übersprungen (Mailversand)' if SKIPPED else ''))
sys.exit(0 if n_ok==len(results) else 1)
