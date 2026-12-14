"""Save recovery and touch layout checks in isolated Edge; no remote translation or analytics."""
import http.server,json,subprocess,threading,time,urllib.request
import check_opening_movie as browser
from campaign_test_country import install
ROOT=browser.ROOT
OUT=ROOT.parent/'stella-save-recovery-check'

def main():
    OUT.mkdir(exist_ok=True);browser.OUT=OUT;profile=OUT/('edge-profile-'+str(time.time_ns()))
    class Server(http.server.ThreadingHTTPServer):request_queue_size=64
    server=Server(('127.0.0.1',0),browser.Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
    startup=subprocess.STARTUPINFO();startup.dwFlags|=subprocess.STARTF_USESHOWWINDOW;startup.wShowWindow=0
    log=(OUT/'edge.log').open('w');process=subprocess.Popen(['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','--headless=new','--guest','--disable-gpu','--no-first-run','--disable-background-networking','--mute-audio','--remote-debugging-port=0','--remote-allow-origins=*','--user-data-dir='+str(profile),'about:blank'],startupinfo=startup,creationflags=subprocess.CREATE_NO_WINDOW,stdout=subprocess.DEVNULL,stderr=log)
    c=None;checks=[]
    def passed(value):checks.append(value);print('PASS',value,flush=True)
    try:
        deadline=time.monotonic()+35
        while True:
            assert time.monotonic()<deadline,'Edge startup timeout'
            try:
                port=int((profile/'DevToolsActivePort').read_text().splitlines()[0]);targets=json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list'));break
            except (OSError,IndexError,ValueError):time.sleep(.1)
        c=browser.CDP(next(v['webSocketDebuggerUrl'] for v in targets if v['type']=='page'))
        c.send('Page.enable');c.send('Runtime.enable');c.send('Network.enable');c.send('Network.setBlockedURLs',{'urls':['https://*']})
        install(c);c.send('Page.addScriptToEvaluateOnNewDocument',{'source':"localStorage.setItem('vn_language','en')"})
        base=f'http://127.0.0.1:{server.server_port}'
        c.send('Emulation.setDeviceMetricsOverride',dict(width=844,height=390,deviceScaleFactor=1,mobile=True))
        c.send('Emulation.setTouchEmulationEnabled',dict(enabled=True))
        c.send('Page.navigate',{'url':base+'/index.html?lang=en'})
        c.wait("typeof engine!=='undefined'&&document.querySelector('#btn-loading-ok')?.style.visibility===''",120)
        c.click('#btn-loading-ok')
        c.evaluate("engine.openingMovie.finish();VN_CONFIG.openingMovieIdleMs=3600000")
        c.wait("engine.openingMovie.phase==='idle'")
        c.evaluate("engine._startFromLabel('chapter1_morning_gate')")
        c.wait("!!engine.currentText && engine.waitingForInput")
        sizes=c.evaluate("""[...document.querySelectorAll('.quick-menu-btn')].map(el=>{
            const r=el.getBoundingClientRect();
            return [r.height, r.top, r.right, getComputedStyle(el.querySelector('.menu-key')).display];
        })""")
        assert len(sizes)==4 and all(h>=36 and y>=0 and x<=844 and key=='none' for h,y,x,key in sizes),sizes
        assert c.evaluate("document.querySelector('#quick-command-row').getBoundingClientRect().bottom <= document.querySelector('#text-box').getBoundingClientRect().top+1")
        c.shot('touch')
        passed(f'Touch controls fit at 844x390: {sizes}')
        c.click('#btn-quick-load')
        assert c.evaluate("document.body.innerText.includes('No quick save found.')")
        c.evaluate("""(()=>{
            engine._saveToSlot(2);
            const good=JSON.parse(localStorage.vn_save_2);
            localStorage.vn_save_quick='{';
            localStorage.vn_save_1='{';
            localStorage.vn_save_3=JSON.stringify({...good,index:-1});
            localStorage.vn_save_4=JSON.stringify({...good,index:1000000});
            localStorage.vn_save_5=JSON.stringify({...good,label:'missing'});
            localStorage.vn_save_6=JSON.stringify({...good,preview:'<b>literal</b>'});
            engine._openSaveLoad('load');
        })()""")
        assert c.evaluate("""document.querySelectorAll('#save-slots [aria-disabled=true]').length===9 &&
            document.querySelector('#save-slots .save-slot:nth-child(7) .slot-preview').textContent==='<b>literal</b>'""")
        c.shot('slots')
        c.click('#save-slots .save-slot:nth-child(3)')
        c.wait("!document.querySelector('#save-load-modal:not(.hidden)') && engine.waitingForInput")
        c.evaluate("engine._quickLoad()")
        assert c.evaluate("document.body.innerText.includes('Cannot load this save.') && localStorage.vn_save_1==='{'")
        passed('Broken quick and numbered slots leave a later save accessible')
        c.evaluate("engine._openSaveLoad('save')")
        c.click('#save-slots .save-slot:first-child')
        c.wait("!document.querySelector('#confirm-modal').classList.contains('hidden')")
        c.click('#btn-confirm-no')
        assert c.evaluate("localStorage.vn_save_1==='{'")
        passed('Cancelling overwrite preserves damaged data')
        for lang in ['ja','zh-CN','zh-TW','ko','en']:
            c.evaluate(f"engine._setLanguage('{lang}')")
            messages=c.evaluate("['quickEmpty','saveUnreadable','saveUnavailable'].map(k=>engine._t(k))")
            assert all(messages) and not set(messages).intersection(['quickEmpty','saveUnreadable','saveUnavailable'])
            if lang!='ja':
                assert not any(any(0x3040<=ord(ch)<=0x30ff for ch in msg) for msg in messages),messages
            passed(f'{lang} messages: {messages}')
        c.evaluate("engine._setLanguage('ja')")
        c.evaluate("engine._loadFromSlot(2)")
        c.wait("engine.currentLanguage==='en' && engine.waitingForInput && engine.currentLabel==='chapter1_morning_gate'")
        passed('English save restores from Japanese')
        assert not c.errors,c.errors
    finally:
        if c:c.sock.close()
        process.terminate();process.wait(timeout=10);server.shutdown();log.close()

if __name__=='__main__':
    main()
