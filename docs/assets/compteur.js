/* greenserver.be — compteur de visites / visit counter
   Compte les visites avec GoatCounter, sans cookies. Les chiffres ne sont visibles que dans le tableau de bord GoatCounter.
   Le code est servi par ce site : aucun script extérieur ne tourne à côté des outils. N'envoie que l'adresse et le titre
   de la page, le site d'où vient le visiteur et la taille de son écran ; jamais le contenu des fichiers déposés.
   Pour ne pas compter ses propres visites : ouvrir https://greenserver.be/#toggle-goatcounter une fois par navigateur. */
(() => {
  "use strict";
  const ENDPOINT = "https://greenserver.goatcounter.com/count";
  const KEY = "skipgc";
  const read = () => { try { return localStorage.getItem(KEY) === "t"; } catch (e) { return false; } };

  if (location.hash === "#toggle-goatcounter") {
    const skip = !read();
    try { skip ? localStorage.setItem(KEY, "t") : localStorage.removeItem(KEY); } catch (e) { /* stockage bloqué */ }
    const fr = document.documentElement.lang === "fr";
    alert(read()
      ? (fr ? "Vos visites ne sont plus comptées dans ce navigateur." : "Your visits are no longer counted in this browser.")
      : (fr ? "Vos visites sont comptées dans ce navigateur." : "Your visits are counted in this browser."));
  }
  if (location.hostname !== "greenserver.be" || read()) return;

  const send = () => {
    let ref = "";
    try { if (document.referrer && new URL(document.referrer).hostname !== location.hostname) ref = document.referrer; } catch (e) { /* referrer illisible */ }
    const url = ENDPOINT + "?" + new URLSearchParams({
      p: location.pathname, t: document.title, r: ref,
      s: [screen.width, screen.height, window.devicePixelRatio || 1].join(","),
      rnd: Math.random().toString(36).slice(2, 8)
    });
    if (!(navigator.sendBeacon && navigator.sendBeacon(url))) new Image().src = url;
  };
  if (document.prerendering) document.addEventListener("prerenderingchange", send, { once: true });
  else send();
})();
