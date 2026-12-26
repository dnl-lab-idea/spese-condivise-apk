// Ponte tra l'app e il database: l'app chiede "claude.use(...)" e qui rispondiamo con Firebase.
(function(){let res;const ready=new Promise(r=>{res=r});window.__apiResolve=res;
  window.claude={use:async n=>{const api=await ready;return api&&api[n]||null}};})();
