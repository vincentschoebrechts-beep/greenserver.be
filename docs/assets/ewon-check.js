/* greenserver.be — eWon Security Check / Contrôle de sécurité eWon
   Reads an eWon Flexy backup (.tar, .zip, or config.txt / comcfg.txt / program.bas) and ticks, point by point,
   what is safe and what isn't. Needs assets/ewon.js (EwonCore) for the tar, zip and CSV reading.
   Everything runs in the browser: nothing is sent anywhere, and secrets found in the files are never displayed. */

/* ======================= Engine (no DOM) ======================= */
const EwonCheck = (() => {
  "use strict";
  const Core = typeof EwonCore !== "undefined" ? EwonCore : require("./ewon.js");

  const PASSWORD_PARAMS = ["FtpPassword", "SmtpAuthPass", "DMClientPwd", "PPPClPassword1", "PPPClPassword2", "CBDDnsPass",
    "DefAdmPass", "WANPxyPass", "AdslPass", "PIN", "WifiPSK", "UsbIpPwd", "BoltCfgPassword", "VPNSecretKey"];
  const CLEAR_PORTS = new Set([21, 23, 25, 80, 81, 110, 143, 502, 1883, 2525, 8025, 8080]);
  // first firmware with the March 2026 fixes (HMS Security Advisory 2026-03-09-001)
  const SAFE_FW = { flexy: [15, 0, 4], 22: [22, 1, 6], 23: [23, 0, 3] };
  const FW_RE = /\b(1[0-9]|2[0-9])\.(\d{1,2})s(\d{1,2})(?:PR\d*)?\b/;

  /* ---------- reading ---------- */
  const linesOf = (text) => text.split(/\r\n|\n|\r/);

  function parseParams(text) {
    const params = new Map(), users = [], tags = [];
    let section = "", header = null;
    for (const line of linesOf(text)) {
      if (/^:/.test(line)) { section = line.slice(1).trim(); header = null; continue; }
      if (/^(TagList|UserList)$/i.test(section)) {
        if (!line.includes(";")) continue;
        const f = Core.splitFields(line).map((x) => x.value);
        if (!header) { header = f; continue; }
        const row = {};
        header.forEach((h, i) => { row[h] = f[i] === undefined ? "" : f[i]; });
        (/^User/i.test(section) ? users : tags).push(row);
        continue;
      }
      const m = /^([A-Za-z_][\w.]*):(.*)$/.exec(line);
      if (m && !params.has(m[1])) params.set(m[1], m[2]);
    }
    return { params, users, tags };
  }

  function kindOf(name, text) {
    const b = Core.basename(name).toLowerCase();
    if (/\.bas$/.test(b)) return "bas";
    if (/^comcfg/.test(b) || (/^EthIP:/m.test(text) && /^WANCnx:/m.test(text))) return "com";
    if (/^config/.test(b) || /^:System\s*$/m.test(text) || /^:TagList/m.test(text)) return "sys";
    if (/^Rem --- eWON start section/mi.test(text)) return "bas";
    return "other";
  }

  // files: [{ name, data: Uint8Array }]
  function readDevice(files) {
    const dv = { com: null, sys: null, users: [], tags: [], scripts: [], keys: [], addons: [], logins: null, fw: null, files: [] };
    for (const f of files) {
      const base = Core.basename(f.name);
      dv.files.push(base);
      if (/^jvmrun$/i.test(base) || /\.jar$/i.test(base)) dv.addons.push(base);
      const text = Core.latin1Decode(f.data);
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) && !/^(comcfg|config)/i.test(base)) dv.keys.push(base);
      const kind = kindOf(f.name, text);
      if (kind === "com") dv.com = parseParams(text).params;
      else if (kind === "sys") {
        const p = parseParams(text);
        dv.sys = p.params; dv.users = p.users; dv.tags = p.tags;
      } else if (kind === "bas") dv.scripts.push({ name: base, lines: linesOf(text) });
      else {
        if (/secu-Authentication (failure|success)/.test(text)) dv.logins = readLogins(text, dv.logins);
        if (!dv.fw && /\.(txt|htm|html|csv)$/i.test(base)) {
          const m = FW_RE.exec(text);
          if (m) dv.fw = { value: m[0], file: base };
        }
      }
    }
    if (!dv.com && !dv.sys && !dv.scripts.length) return null;
    dv.name = (dv.sys && dv.sys.get("Identification")) || "";
    return dv;
  }

  function readLogins(text, prev) {
    const r = prev || { fails: 0, oks: 0, worst: 0, run: 0 };
    for (const l of linesOf(text)) {
      if (/secu-Authentication failure/.test(l)) { r.fails++; r.run++; r.worst = Math.max(r.worst, r.run); }
      else if (/secu-Authentication success/.test(l)) { r.oks++; r.run = 0; }
    }
    return r;
  }

  /* ---------- BASIC script ---------- */
  function stripComment(line) {
    if (/^\s*rem\b/i.test(line)) return "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') q = !q;
      else if (!q && line[i] === "/" && line[i + 1] === "/" ) return line.slice(0, i);
    }
    return line;
  }
  const splitArgs = (s) => {
    const out = []; let cur = "", q = false;
    for (const ch of s) {
      if (ch === '"') q = !q;
      if (ch === "," && !q) { out.push(cur.trim()); cur = ""; } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };

  // Where the script holds a secret. Returns the line and the kind of secret, never its value.
  function findSecrets(scripts) {
    const out = [];
    for (const s of scripts) s.lines.forEach((raw, i) => {
      const code = stripComment(raw);
      const add = (kind) => { if (!out.some((o) => o.file === s.name && o.line === i + 1)) out.push({ file: s.name, line: i + 1, kind }); };
      const t2m = /SETSYS\s+PRG\s*,\s*"T2MCFG"\s*,\s*(.+)$/i.exec(code);
      if (t2m) {
        const a = splitArgs(t2m[1]);
        if (a.length >= 3 && /^"[^"]+"$/.test(a[2])) add("t2m");
        else if (a.length < 3 && /^"[^"]{8,}"$/.test(a[0])) add("t2mkey");
      }
      if (/SETSYS\s+\w+\s*,\s*"(?:\w*pass(?:word)?\d?|\w*pwd|pin|wifipsk|t2mkey)"\s*,\s*"[^"]+"/i.test(code)) add("pwd");
      if (/\bauthorization\s*:\s*(?:basic|bearer)\s+[A-Za-z0-9+/=._-]{6,}/i.test(raw)) add("pwd");
      if (/\/\/[^\s"/:@]+:[^\s"/@]+@/.test(raw) || /"[\w.-]+:[^"@\s/]{2,}@[\w.-]+/.test(code)) add("pwd");
      if (/\b(?:pin\s*code|code\s*pin|pincode|sim\s*pin)\b\s*(?:[:=]|is|est)\s*"?\d{4,8}\b/i.test(raw)) add("pin");
      // pwd=xxx, password: xxx… in a string or a comment
      const inText = /\b(?:pwd|passwd|password|passwort|mdp|mot de passe|api[_-]?key|token|secret)\s*[:=]\s*([^\s"'&;+,)]{3,})/i.exec(raw);
      if (inText && !/^(?:getsys|str\$|chr\$|len|\w+\$)/i.test(inText[1])) add("pwd");
      // Password$ = "xxx"
      if (/\b\w*(?:pwd|passwd|password|passwort|mdp|token|secret|apikey)\w*\$\s*=\s*"[^"]{3,}"/i.test(code)) add("pwd");
    });
    return out;
  }

  // SETSYS lines that change a SYS or COM parameter
  function findSetsys(scripts) {
    const out = [];
    for (const s of scripts) s.lines.forEach((raw, i) => {
      const re = /SETSYS\s+(SYS|COM)\s*,\s*"(\w+)"\s*,\s*("[^"]*"|[^,:]+)/gi;
      const code = stripComment(raw);
      let m;
      while ((m = re.exec(code))) {
        const v = m[3].trim();
        const lit = /^"([^"]*)"$/.exec(v);
        const literal = lit ? lit[1] : (/^\d+$/.test(v) ? v : null);
        out.push({ file: s.name, line: i + 1, param: m[2], literal });
      }
    });
    return out;
  }
  // values that open the eWon up: [test, serious?]
  const OPENERS = {
    wanitfprot: [(v) => v === "2", true], rtenauthrt: [(v) => v === "0", true], secureusr: [(v) => v === "0", true],
    opcuapolicynoneen: [(v) => v === "1", true], opcuapolicybasic256en: [(v) => v === "1", true],
    fwrdtowan: [(v) => v === "1", false], ebuddyauth: [(v) => v === "0", false], usbipenable: [(v) => v === "1", false],
    closeddevice: [(v) => /^\d+$/.test(v) && (+v & 17) !== 17, false]
  };

  function findHttp(scripts) {
    const hosts = new Set(); let count = 0;
    for (const s of scripts) for (const raw of s.lines) {
      const re = /http:\/\/([\w.-]*)/gi, code = stripComment(raw);
      let m;
      while ((m = re.exec(code))) { count++; if (m[1]) hosts.add(m[1]); }
    }
    return { count, hosts: [...hosts] };
  }

  /* ---------- small helpers ---------- */
  const ipNum = (s) => { const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s || ""); return m ? ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0 : 0; };
  const isPrivate = (n) => (n >>> 24) === 10 || (n >>> 20) === 0xAC1 || (n >>> 16) === 0xC0A8 || (n >>> 16) === 0xA9FE || (n >>> 22) === 0x191;
  function parseFw(v) { const m = FW_RE.exec(v || ""); return m ? [+m[1], +m[2], +m[3]] : null; }
  function cmpFw(a, b) { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; }
  const secretState = (v) => !v ? "empty" : /^#_[1-5]_/.test(v) ? "old" : /^#_\d+_/.test(v) ? "enc" : "clear";

  /* ---------- the checks ----------
     Each returns { id, group, s, d }. s: "bad" not safe, "warn" to improve, "ask" for the user to confirm, "ok", "na" not visible. */
  // cleaned: the user says the passwords were replaced by the Backup Cleaner, so clear ones are expected
  function evaluate(dv, fwTyped, cleaned) {
    const out = [];
    const put = (id, group, s, d) => out.push({ id, group, s, d: d || {} });
    const com = (k) => dv.com ? dv.com.get(k) : undefined;
    const sys = (k) => dv.sys ? dv.sys.get(k) : undefined;
    const hasScript = dv.scripts.length > 0;
    const sets = findSetsys(dv.scripts);
    const wanOpen = com("WANItfProt") === "2";

    /* accounts */
    if (!dv.sys) { put("adm", "acc", "ask", { c: "unknown" }); put("users", "acc", "na"); }
    else {
      const adm = dv.users.find((u) => /^adm$/i.test(u.Login));
      const st = adm ? secretState(adm.Password) : "unknown";
      if (st === "clear" && cleaned) put("adm", "acc", "ask", { c: "cleaned" });
      else if (st === "clear" && /^adm$/i.test(adm.Password)) put("adm", "acc", "warn", { c: "default" });
      else put("adm", "acc", "ask", { c: st });
      if (!dv.users.length) put("users", "acc", "na");
      else if (dv.users.length === 1) put("users", "acc", "warn", { c: "one", login: dv.users[0].Login });
      else if (dv.users.every((u) => u.Right === "-1")) put("users", "acc", "warn", { c: "full", n: dv.users.length });
      else put("users", "acc", "ok", { n: dv.users.length });
    }
    const flag = (id, group, v, badValue, status) => put(id, group, v === undefined ? "na" : v === badValue ? status : "ok", { v });
    flag("pages", "acc", sys("SecureUsr"), "0", "bad");
    flag("idle", "acc", sys("LogoutOnIdle"), "0", "warn");
    const cors = sys("CORSAllowedHosts");
    put("cors", "acc", cors === undefined ? "na" : cors.trim() === "" ? "ok" : /\*/.test(cors) ? "bad" : "warn", { v: cors });
    if (!dv.logins) put("logins", "acc", "na");
    else put("logins", "acc", dv.logins.worst >= 5 ? "warn" : "ok", dv.logins);

    /* Internet side */
    const rules = [];
    if (com("ProxyEnabled") === "1") for (let i = 1; i <= 10; i++) {
      const proto = com("ProxyProto" + i), side = com("ProxySide" + i);
      if (proto && proto !== "0" && side && side !== "0")
        rules.push({ side, port: com("ProxyPort" + i), host: com("ProxySrvIpAddr" + i), to: com("ProxySrvPort" + i) });
    }
    const inward = rules.filter((r) => r.side === "1"), outward = rules.filter((r) => r.side === "2");
    const ext = com("ProxyExtItf"), nat = com("NAT11Itf");
    const natWan = nat === "2", fwdWan = inward.length > 0 && ext !== "2";
    // a WAN that leads straight to the Internet: modem, ADSL or a public fixed address
    const wanIp = com("UseBOOTP2") === "0" && com("WANCnx") === "2" ? ipNum(com("EthIpAddr2")) : 0;
    const inet = /^[13]$/.test(com("WANCnx") || "") || (fwdWan && ext === "1") || (wanIp !== 0 && !isPrivate(wanIp));
    // WANItfProt 2 is the only way to let the customer's network in: not a fault when something here needs it
    const prot = com("WANItfProt"), wanNeeded = wanOpen && (natWan || fwdWan);
    put("wan", "wan", prot === undefined ? "na" : !wanOpen ? "ok" : wanNeeded && !inet ? "warn" : "bad", {
      v: prot, c: !wanNeeded ? "plain" : inet ? "inet" : "needed", natWan, ports: fwdWan ? inward.map((r) => r.port) : [],
      lines: sets.filter((x) => /^wanitfprot$/i.test(x.param) && x.literal === "2").map((x) => x.line),
      modbus: sys("MbsSlaveEn") === "1" && dv.tags.some((t) => t.MbsTcpEnabled === "1"),
      swap: inward.length > 0 && sets.some((x) => /^proxyextitf$/i.test(x.param) && x.literal !== "2") });
    if (!dv.com) put("fwd", "wan", "na");
    else {
      const list = inward.map((r) => ({ port: r.port, to: r.host + ":" + r.to }));
      put("fwd", "wan", natWan || fwdWan ? (wanOpen && inet ? "bad" : "warn") : "ok", { list, natWan, vpn: ext === "2", wanOpen });
    }
    flag("out", "wan", com("FwrdToWAN"), "1", "warn");
    flag("tf", "wan", com("RTEnAuthRt"), "0", "bad");
    const lan = com("EthIP"), lanM = com("EthMask"), wan = com("EthIpAddr2"), wanM = com("EthIpMask2");
    if (!dv.com || com("UseBOOTP2") !== "0" || !ipNum(wan) || !ipNum(lan)) put("nets", "wan", "na");
    else {
      const m = (ipNum(lanM) & ipNum(wanM)) >>> 0;
      put("nets", "wan", ((ipNum(lan) & m) >>> 0) === ((ipNum(wan) & m) >>> 0) ? "bad" : "ok", { lan, wan });
    }
    if (!dv.com) put("wifi", "wan", "na");
    else {
      const used = com("WANCnx") === "4" || !!(com("WifiSSID") || "").trim(), sec = com("WifiSec");
      put("wifi", "wan", used && (sec === "1" || sec === "3") ? "bad" : "ok", { used, sec });
    }
    const clear = outward.filter((r) => CLEAR_PORTS.has(+r.to));
    put("relay", "wan", !dv.com ? "na" : clear.length ? "warn" : "ok", { list: clear.map((r) => ({ port: r.port, to: r.host + ":" + r.to })) });

    /* services */
    const cd = com("ClosedDevice");
    if (!dv.com) put("ftp", "srv", "na");
    else if (cd === undefined) put("ftp", "srv", "warn", { missing: true, set: 21 });
    else {
      const bits = +cd || 0, where = [];
      if (!(bits & 1)) where.push("LAN");
      if (!(bits & 16)) where.push("VPN");
      put("ftp", "srv", where.length ? "warn" : "ok", { v: cd, where, set: bits | 21 });
    }
    const eb = com("eBuddyAuth");
    put("ebuddy", "srv", eb === undefined ? "na" : eb === "1" || com("CfgProtoDis") === "1" ? "ok" : "warn", { v: eb });
    if (!dv.sys || sys("MbsSlaveEn") === undefined) put("modbus", "srv", "na");
    else if (sys("MbsSlaveEn") !== "1") put("modbus", "srv", "ok", { c: "off" });
    else {
      const pub = dv.tags.filter((t) => t.MbsTcpEnabled === "1"), w = pub.filter((t) => t.ForceRO !== "1");
      const d = { n: pub.length, w: w.length, wanOpen };
      if (!pub.length) put("modbus", "srv", "warn", Object.assign(d, { c: "idle" }));
      else if (w.length) put("modbus", "srv", wanOpen ? "bad" : "warn", Object.assign(d, { c: "write" }));
      else put("modbus", "srv", wanOpen ? "warn" : "ok", Object.assign(d, { c: "read" }));
    }
    const gwNames = ["IpIsoSrvPort", "IpFinsSrvPort", "IpEipSrvPort"];
    const gw = gwNames.filter((k) => +sys(k) > 0).map((k) => ({ k, port: sys(k) }));
    put("gateways", "srv", gwNames.every((k) => sys(k) === undefined) ? "na" : gw.length ? "warn" : "ok", { list: gw });
    if (!dv.sys) put("snmp", "srv", "na");
    else {
      let read = 0, write = 0, easy = false;
      for (let i = 1; i <= 5; i++) {
        const name = (sys("SnmpCom" + i) || "").trim();
        if (!name) continue;
        if (sys("SnmpW" + i) === "1") write++; else if (sys("SnmpR" + i) === "1") read++; else continue;
        if (/^(public|private)$/i.test(name)) easy = true;
      }
      put("snmp", "srv", write ? "bad" : read ? "warn" : "ok", { read, write, easy });
    }
    const ua = sys("OpcuaEnabled"), weak = sys("OpcuaPolicyNoneEn") === "1" || sys("OpcuaPolicyBasic256En") === "1";
    put("opcua", "srv", ua === undefined ? "na" : ua !== "1" ? "ok" : weak ? "bad" : "warn", { weak });
    flag("usbip", "srv", com("UsbIPEnable"), "1", "warn");
    flag("ntprelay", "srv", sys("NTPRelayEnable"), "1", "warn");
    if (!dv.sys) put("ioserv", "srv", "na");
    else {
      const idle = [];
      for (let i = 0; i < 10; i++) {
        const n = (sys("IOSrv" + i) || "").trim();
        if (n && /Enabled[ABC]:1/.test(sys("IOSrvData" + i) || "") && !dv.tags.some((t) => t.ServerName === n)) idle.push(n);
      }
      put("ioserv", "srv", idle.length ? "warn" : "ok", { idle });
    }
    put("ports", "srv", "ask");

    /* Talk2M */
    const vk = cleaned && !/PRIVATE KEY/.test(com("VPNSecretKey") || "") ? "" : com("VPNSecretKey"), tk = com("T2MKey");
    if (!dv.com) put("t2mkey", "t2m", "na");
    else put("t2mkey", "t2m", secretState(vk) === "clear" ? "bad" : (tk || "").trim() ? "bad" : "ok", { c: secretState(vk) === "clear" ? "vpn" : "global" });
    put("t2m2fa", "t2m", "ask"); put("t2mfw", "t2m", "ask"); put("t2musers", "t2m", "ask"); put("ecatcher", "t2m", "ask");

    /* BASIC script */
    const secrets = findSecrets(dv.scripts);
    put("secrets", "bas", !hasScript ? "na" : secrets.length ? "bad" : "ok", { list: secrets });
    const opens = sets.filter((x) => x.literal !== null && !(wanNeeded && !inet && /^wanitfprot$/i.test(x.param)) && OPENERS[x.param.toLowerCase()] && OPENERS[x.param.toLowerCase()][0](x.literal));
    put("reopen", "bas", !hasScript ? "na" : opens.length ? (opens.some((x) => OPENERS[x.param.toLowerCase()][1]) ? "bad" : "warn") : "ok", { list: opens });
    const dyn = [];
    for (const x of sets) if (x.literal === null && !/^(identification|information)$/i.test(x.param) && !dyn.some((k) => k.toLowerCase() === x.param.toLowerCase())) dyn.push(x.param);
    put("remote", "bas", !hasScript ? "na" : dyn.length ? "warn" : "ok", { list: dyn });
    const http = findHttp(dv.scripts);
    put("http", "bas", !hasScript ? "na" : http.count ? "warn" : "ok", http);

    /* device */
    const fwText = (fwTyped || "").trim(), fw = parseFw(fwText);
    if (!fw) put("fw", "dev", "ask", { bad: fwText !== "" });
    else {
      const min = fw[0] >= 20 ? (SAFE_FW[fw[0]] || SAFE_FW[23]) : SAFE_FW.flexy;
      put("fw", "dev", cmpFw(fw, min) < 0 ? "bad" : "ok", { v: fwText, min: min[0] + "." + min[1] + "s" + min[2] });
    }
    const sd = com("SDConfigEnable"), usb = com("USBConfigEnable");
    put("sdusb", "dev", sd === undefined && usb === undefined ? "na" : sd === "1" || usb === "1" ? "warn" : "ok",
      { list: [sd === "1" ? "SDConfigEnable" : "", usb === "1" ? "USBConfigEnable" : ""].filter(Boolean) });
    let nClear = 0, nOld = 0;
    const count = (v) => { const st = secretState(v); if (st === "clear") nClear++; else if (st === "old") nOld++; };
    for (const k of PASSWORD_PARAMS) { count(sys(k)); count(com(k)); }
    dv.users.forEach((u) => count(u.Password));
    const replaced = cleaned ? nClear : 0;
    nClear -= replaced;
    put("file", "dev", nClear || nOld || dv.keys.length ? "warn" : "ok", { nClear, nOld, keys: dv.keys, replaced });
    put("addon", "dev", dv.addons.length ? "ask" : "ok", { list: dv.addons });
    put("clock", "dev", sys("NtpEnable") === undefined ? "na" : sys("NtpEnable") === "1" ? "ok" : "warn", { tz: sys("Timezone") || "" });
    return out;
  }

  /* ---------- opening what the user dropped ---------- */
  function tarFiles(u8) {
    return Core.parseTar(u8).entries.filter((e) => !e.meta && !e.global && e.name && Core.isRegular(e.type)).map((e) => ({ name: e.name, data: e.data }));
  }
  // one dropped file -> [{ label, files }], or [{ loose: {name, data} }] for a lone text file
  async function open(name, u8) {
    if (Core.isZip(u8)) {
      const zf = await Core.parseZip(u8), res = [];
      for (const f of zf) {
        if (Core.isTar(f.data)) res.push({ label: Core.basename(f.name), files: tarFiles(f.data) });
        else if (Core.isGzip(f.data)) { const t = await Core.gunzip(f.data); if (Core.isTar(t)) res.push({ label: Core.basename(f.name), files: tarFiles(t) }); }
      }
      return res.length ? res : [{ label: name, files: zf }];
    }
    if (Core.isGzip(u8)) {
      const t = await Core.gunzip(u8);
      if (!Core.isTar(t)) throw new Error("gz");
      return [{ label: name, files: tarFiles(t) }];
    }
    if (Core.isTar(u8)) return [{ label: name, files: tarFiles(u8) }];
    if (/\.(txt|bas)$/i.test(name)) return [{ loose: { name, data: u8 } }];
    throw new Error("format");
  }

  /* ---------- made-up eWon for the example button ---------- */
  function demo() {
    const enc = (s) => Core.latin1Encode(s);
    const com = ["EthIP:10.0.0.53", "EthMask:255.255.255.0", "EthIpAddr2:192.168.10.20", "EthIpMask2:255.255.255.0", "UseBOOTP2:0",
      "NatItf:3", "WANItfProt:2", "WANCnx:2", "RTEnAuthRt:1", "FwrdToWAN:0", "VPNCnxType:2", "ProxyEnabled:1", "ProxyProto1:2", "ProxySide1:1",
      "ProxyPort1:82", "ProxySrvPort1:80", "ProxySrvIpAddr1:10.0.0.60", "ProxyExtItf:0", "NAT11Itf:0", "eBuddyAuth:0", "SDConfigEnable:1",
      "USBConfigEnable:1", "UsbIPEnable:0", "WifiSec:0", "T2MKey:", "VPNSecretKey:#_6_AAAA", "WifiPSK:#_6_BBBB", "ClosedDevice:0"].join("\r\n");
    const sys = [":System", "Identification:Demo machine", "SecureUsr:1", "NtpEnable:1", "Timezone:Europe/Brussels", "MbsSlaveEn:1", "IpIsoSrvPort:102",
      "IpFinsSrvPort:9600", "IpEipSrvPort:44818", "SnmpCom1:", "OpcuaEnabled:0", "NTPRelayEnable:0", "CORSAllowedHosts:", "LogoutOnIdle:1", "",
      ":TagList", '"Id";"Name";"ServerName";"MbsTcpEnabled";"ForceRO"', '1;"Speed";"MODBUS";1;0', '2;"Temperature";"MODBUS";1;0', '3;"Running";"MODBUS";1;1', "",
      ":UserList", '"Id";"FirstName";"LastName";"Login";"Password";"Information";"Right"', '1;"";"";"adm";#_6_CCCC;"";-1'].join("\r\n");
    const bas = ["Rem --- eWON start section: Init Section", "Start:", 'Server$ = "http://10.0.0.60/login.cgi"', 'Data$ = "pwd=example"',
      'SETSYS COM,"LOAD"', 'SETSYS COM,"WANItfProt","2"', 'SETSYS COM,"SAVE"', "End"].join("\r\n");
    return [{ name: "comcfg.txt", data: enc(com) }, { name: "config.txt", data: enc(sys) }, { name: "program.bas", data: enc(bas) },
            { name: "usr/info.txt", data: enc("15.0s2") }];
  }

  // what the port test needs to know about this eWon
  function portTest(dv) {
    const ports = [["21", "FTP"], ["80", "Web"], ["81", "Web"], ["102", "ISO TCP"], ["443", "Web (HTTPS)"], ["502", "Modbus TCP"], ["4840", "OPC UA"],
                   ["6000", "USB/IP"], ["9600", "FINS"], ["44818", "EtherNet/IP"]];
    let ip = "";
    if (dv && dv.com) {
      ip = dv.com.get("EthIP") || "";
      for (let i = 1; i <= 10; i++) {
        const p = dv.com.get("ProxyPort" + i);
        if (p && p !== "0" && /^\d+$/.test(p) && dv.com.get("ProxyProto" + i) !== "0" && !ports.some((x) => x[0] === p)) ports.push([p, "Proxy"]);
      }
      ports.sort((a, b) => a[0] - b[0]);
    }
    return { ip, ports };
  }

  return { readDevice, evaluate, open, demo, portTest, findSecrets, findSetsys, parseFw };
})();
if (typeof module !== "undefined") module.exports = EwonCheck;

/* ======================= Page ======================= */
(() => {
  "use strict";
  if (typeof document === "undefined" || !document.getElementById("ck-files")) return;
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else if (v !== false && v != null) n.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  };
  const join = (a, and) => a.length < 2 ? (a[0] || "") : a.slice(0, -1).join(", ") + " " + and + " " + a[a.length - 1];

  /* ---------- language: English by default, French if chosen (?lang=fr or remembered choice) ---------- */
  const recall = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const remember = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
  let lang = (() => {
    const asked = new URLSearchParams(location.search).get("lang");
    if (asked === "fr" || asked === "en") { remember("langue", asked); return asked; }
    const memo = recall("langue");
    if (memo === "fr" || memo === "en") return memo;
    return document.documentElement.dataset.auto !== undefined && /^fr/i.test(navigator.language || "") ? "fr" : "en";
  })();

  const UI = {
    en: {
      other: "Français", otherCode: "fr", navTools: "Tools", state: "Runs in your browser",
      title: "eWon Security Check",
      lead: "Drop an eWon Flexy backup: this page goes through it point by point and ticks what's safe and what isn't, with the value to set for each fix.",
      dropTitle: "Drop your eWon backups here",
      dropHint: ".tar (eBuddy or the Backup page), a .zip of backups, or config.txt, comcfg.txt and program.bas together.",
      cleaned: "These backups went through the Backup Cleaner (passwords replaced)", cleanedShort: "passwords replaced by the Backup Cleaner",
      demo: "See an example", privacy: "Your files never leave your computer: this page reads them locally. The passwords it finds are pointed out, never displayed.",
      testTitle: "Then test the eWon itself",
      testLead: "A backup shows the settings, not what really answers on the network. This command tries the usual eWon ports. Paste it into PowerShell on a PC connected to the LAN side, then again from the WAN side with the WAN address.",
      ipLabel: "eWon address", copy: "Copy", copied: "Copied", copyFail: "Select and copy by hand",
      testNote: "From the LAN, only the web page (80) and the services you use should be open. From the WAN, nothing should be. Test the eWon only: scanning a PLC in production can stop it.",
      aboutTitle: "Where the rules come from",
      about: "Rules checked on 10 December 2026 against the HMS Networks documentation and security advisories. A clean result doesn't prove that an eWon is secure: it means none of these known weak points was found.",
      gateTitle: "This tool is locked. Enter the password to open it.", pwdLabel: "Password", pwdOpen: "Open", pwdBad: "Wrong password.",
      footer: "No cookies, anonymous visit count, fonts served from this site.",
      st: { bad: "Not safe", warn: "To improve", ask: "To confirm yourself", ok: "Safe", na: "Not visible in this file" },
      stHint: { ask: "The backup can't tell. Tick each point once you've checked it." },
      groups: { acc: "Accounts", wan: "Internet side", srv: "Services", t2m: "Talk2M", bas: "BASIC script", dev: "Device" },
      fix: "Fix:", fw: "Firmware", fwHint: (f) => f ? "Found in " + f : "Shown on the eWon's System info page", fwPh: "15.1s0",
      report: "Copy the report", print: "Print", remove: "Remove from the list", unnamed: "eWon", example: "Example, made-up eWon",
      fleet: "All your eWons", device: "eWon", and: "and", line: (n) => "line " + n,
      errFormat: "Unknown format: expected a .tar, a .zip, config.txt, comcfg.txt or program.bas.",
      errEmpty: "No eWon configuration found in this file.", errRead: "This file can't be read: ",
      ports: { Web: "Web page", "Web (HTTPS)": "Web page (HTTPS)", Proxy: "Port forwarding" }, open: "OPEN", closed: "closed"
    },
    fr: {
      other: "English", otherCode: "en", navTools: "Outils", state: "Fonctionne dans votre navigateur",
      title: "Contrôle de sécurité eWon",
      lead: "Déposez le backup d'un eWon Flexy : cette page le passe en revue point par point et coche ce qui est sûr et ce qui ne l'est pas, avec la valeur à mettre pour chaque correction.",
      dropTitle: "Déposez vos backups eWon ici",
      dropHint: "Un .tar (eBuddy ou la page Backup), un .zip de backups, ou config.txt, comcfg.txt et program.bas ensemble.",
      cleaned: "Ces backups sont passés par le Backup Cleaner (mots de passe remplacés)", cleanedShort: "mots de passe remplacés par le Backup Cleaner",
      demo: "Voir un exemple", privacy: "Vos fichiers ne quittent jamais votre ordinateur : cette page les lit sur place. Les mots de passe trouvés sont signalés, jamais affichés.",
      testTitle: "Ensuite, testez l'eWon lui-même",
      testLead: "Un backup montre les réglages, pas ce qui répond vraiment sur le réseau. Cette commande essaie les ports habituels d'un eWon. Collez-la dans PowerShell sur un PC branché côté LAN, puis recommencez côté WAN avec l'adresse WAN.",
      ipLabel: "Adresse de l'eWon", copy: "Copier", copied: "Copié", copyFail: "Sélectionnez et copiez à la main",
      testNote: "Côté LAN, seuls la page web (80) et les services que vous utilisez doivent être ouverts. Côté WAN, rien ne doit l'être. Testez uniquement l'eWon : scanner un automate en production peut l'arrêter.",
      aboutTitle: "D'où viennent les règles",
      about: "Règles vérifiées le 10 décembre 2026 dans la documentation et les avis de sécurité de HMS Networks. Un résultat sans défaut ne prouve pas qu'un eWon est sécurisé : il signifie qu'aucun de ces points faibles connus n'a été trouvé.",
      gateTitle: "Cet outil est verrouillé. Entrez le mot de passe pour l'ouvrir.", pwdLabel: "Mot de passe", pwdOpen: "Ouvrir", pwdBad: "Mot de passe incorrect.",
      footer: "Pas de cookies, comptage anonyme des visites, polices servies par ce site.",
      st: { bad: "Pas sûr", warn: "À améliorer", ask: "À confirmer vous-même", ok: "Sûr", na: "Pas visible dans ce fichier" },
      stHint: { ask: "Le backup ne permet pas de le savoir. Cochez chaque point une fois vérifié." },
      groups: { acc: "Comptes", wan: "Côté Internet", srv: "Services", t2m: "Talk2M", bas: "Script BASIC", dev: "Appareil" },
      fix: "Correction :", fw: "Firmware", fwHint: (f) => f ? "Trouvé dans " + f : "Affiché sur la page System info de l'eWon", fwPh: "15.1s0",
      report: "Copier le rapport", print: "Imprimer", remove: "Retirer de la liste", unnamed: "eWon", example: "Exemple, eWon inventé",
      fleet: "Tous vos eWon", device: "eWon", and: "et", line: (n) => "ligne " + n,
      errFormat: "Format inconnu : il faut un .tar, un .zip, config.txt, comcfg.txt ou program.bas.",
      errEmpty: "Aucune configuration d'eWon trouvée dans ce fichier.", errRead: "Ce fichier est illisible : ",
      ports: { Web: "Page web", "Web (HTTPS)": "Page web (HTTPS)", Proxy: "Redirection", "ISO TCP": "ISO TCP" }, open: "OUVERT", closed: "ferme"
    }
  };

  /* ---------- the points ----------
     t = the point when it's safe, x = when it isn't. found/fix depend on the status; d holds the details. */
  const lines = (list, w) => { const a = list.map((x) => x.line || x); return a.length > 6 ? a.slice(0, 6).join(", ") + "…" : join(a, w); };
  const byParam = (list) => {
    const out = [];
    for (const x of list) {
      const g = out.find((o) => o.param.toLowerCase() === x.param.toLowerCase() && o.literal === x.literal);
      if (g) g.lines.push(x.line); else out.push({ param: x.param, literal: x.literal, lines: [x.line] });
    }
    return out;
  };
  const fwd = (l, sep) => l.map((r) => r.port + sep + r.to).join(", ");
  const POINTS = {
    en: {
      adm: { t: "The adm password is strong and used on this eWon only", x: "The adm password is the factory one",
        found: (d) => d.c === "cleaned" ? "Replaced by the Backup Cleaner, so this page can't judge the real one." : d.c === "default" ? "In this file, adm's password is adm, the factory default." : d.c === "clear" ? "It's in clear in this file." : d.c === "old" || d.c === "enc" ? "It's encrypted in the backup, so this page can't judge it." : "config.txt isn't in this file.",
        fix: (d, s) => s === "warn" ? "Change it. If this backup went through the Backup Cleaner, tick the box under the drop area." : "" },
      users: { t: "Each person has their own account", x: "The accounts are shared or have too many rights",
        found: (d, s) => s === "ok" ? d.n + " accounts." : d.c === "one" ? "Only one account, “" + d.login + "”: the log can't tell who did what." : "All " + d.n + " accounts have every right.",
        fix: () => "Create one account per person, with only the rights they need." },
      pages: { t: "The eWon's own pages ask for a login", x: "The eWon's own pages open without a login", found: (d, s) => s === "bad" ? "SecureUsr is 0: user pages open without a password." : "", fix: () => "Set SecureUsr to 1 (SYS cfg)." },
      idle: { t: "The web page logs out on its own", x: "The web page never logs out", found: (d, s) => s === "warn" ? "LogoutOnIdle is 0: a session left open stays open." : "", fix: () => "Set LogoutOnIdle to 1 (SYS cfg)." },
      cors: { t: "No other website can call the eWon", x: "Another website can call the eWon", found: (d, s) => s === "ok" ? "" : "CORSAllowedHosts allows: " + d.v, fix: () => "Empty CORSAllowedHosts (SYS cfg) unless a web application needs it." },
      logins: { t: "No break-in attempt in the login log", x: "Repeated login failures in the log", found: (d, s) => d.fails + " failed logins, " + d.oks + " successful. " + (s === "warn" ? "Up to " + d.worst + " failures in a row." : "Never more than " + d.worst + " failures in a row."),
        fix: () => "Find out who tried, and change the passwords if nobody knows." },
      wan: { t: "The WAN side is closed", x: (d) => d.c === "needed" ? "The WAN side is open, needed here" : "The WAN side is open",
        found: (d, s) => s !== "ok" ? (d.c === "plain" ? "WANItfProt is 2: everything is let in from the WAN, and nothing in this backup seems to need it." : "WANItfProt is 2, needed here for " + join([d.ports.length ? "the forwarding of port " + join(d.ports, "and") : "", d.natWan ? "the 1:1 NAT" : ""].filter(Boolean), "and") + (d.c === "inet" ? ". But this WAN may be reachable from the Internet (4G, ADSL or public address)." : ".")) : "WANItfProt is " + d.v + ": only the VPN and replies get in" + (d.v === "3" ? ", plus ping." : "."),
        fix: (d) => d.c === "needed" ? "Keep it, but have the customer's IT let in only the PCs that need it." + (d.natWan ? "" : " If these PCs can go through Talk2M instead, set ProxyExtItf to 2 and WANItfProt to 1.")
          : (d.c === "inet" ? "Move this access to the VPN" + (d.natWan ? "" : " (ProxyExtItf to 2)") + ", then set WANItfProt to 1 (COM cfg)." : "Set WANItfProt to 1 (COM cfg) and restart.") + (d.lines.length ? " Change it in the BASIC script first (" + (d.lines.length > 1 ? "lines " : "line ") + lines(d.lines, "and") + "): it sets it back to 2." : "") +
            (d.c === "plain" && (d.modbus || d.swap) ? " Keep 2 only if " + join([d.modbus ? "the customer reads Modbus TCP through the WAN address" : "", d.swap ? "the script switches the forwarding to the WAN" : ""].filter(Boolean), "or if") + "." : "") },
      fwd: { t: "No machine is exposed to the WAN", x: "A machine is exposed to the WAN",
        found: (d, s) => s === "ok" ? (d.list.length ? "Port " + fwd(d.list, " leads to ") + ", through the VPN only." : "No port forwarding.") : (d.natWan ? "1:1 NAT is on for the WAN. " : "") + (d.list.length && !d.vpn ? "From the WAN, port " + fwd(d.list, " leads to ") + ". " : "") + (d.wanOpen ? "" : "For now, the WAN protection blocks it."),
        fix: (d, s) => s === "warn" && d.wanOpen ? "If this access is useful, have the customer's IT let in only the PCs that need it. Otherwise, remove it." : d.natWan ? "Set NAT11Itf to 0 or 1 (COM cfg)." : "Set ProxyExtItf to 2 so it only works through the VPN, or delete the rule." },
      out: { t: "LAN machines can't go out to the Internet", x: "LAN machines can go out to the Internet", found: (d, s) => s === "warn" ? "FwrdToWAN is 1: every machine behind the eWon can go out through it." : "", fix: () => "Set FwrdToWAN to 0 (COM cfg), unless a machine needs it." },
      tf: { t: "Transparent forwarding asks for a password", x: "Transparent forwarding asks for no password", found: (d, s) => s === "bad" ? "RTEnAuthRt is 0." : "", fix: () => "Set RTEnAuthRt to 1 (COM cfg)." },
      nets: { t: "LAN and WAN are two separate networks", x: "LAN and WAN are the same network", found: (d) => "LAN " + d.lan + ", WAN " + d.wan + ".", fix: () => "Give the machine LAN and the customer's network two different address ranges." },
      wifi: { t: "Wi-Fi is encrypted", x: "Wi-Fi is poorly encrypted", found: (d, s) => !d.used ? "No Wi-Fi network set up." : s === "bad" ? (d.sec === "1" ? "WifiSec is 1: no encryption." : "WifiSec is 3: WEP, long broken.") : "", fix: () => "Set WifiSec to 2, WPA/WPA2 (COM cfg)." },
      relay: { t: "Nothing is relayed in clear", x: "Data may be relayed in clear", found: (d, s) => s === "ok" ? "" : "LAN port " + fwd(d.list, " goes out to ") + ", a port that isn't encrypted by itself.", fix: () => "Use an encrypted port if the machine can. Otherwise, a dedicated account with few rights." },
      ftp: { t: "FTP is closed", x: "FTP is open", found: (d, s) => s === "ok" ? "ClosedDevice is " + d.v + "." : d.missing ? "ClosedDevice isn't in the backup: older firmware leaves FTP open." : "ClosedDevice is " + d.v + ": FTP is open on the " + join(d.where, "and") + " side, and sends passwords in clear.",
        fix: (d) => "Set ClosedDevice to " + d.set + " (COM cfg) and restart. Open FTP again only for a backup or an update." },
      ebuddy: { t: "eBuddy asks for a password", x: "eBuddy asks for no password", found: (d, s) => s === "warn" ? "eBuddyAuth is " + d.v + "." : "", fix: () => "Set eBuddyAuth to 1 (COM cfg)." },
      modbus: { t: "Nobody can write over Modbus TCP", x: "Anyone can use Modbus TCP",
        found: (d, s) => d.c === "off" ? "Modbus TCP server off." : d.c === "idle" ? "The server is on but publishes no tag." : d.c === "read" ? d.n + " tags published, all read-only" + (s === "warn" ? ", but the WAN is open." : ".") : (d.w === d.n ? "All " + d.n : d.w + " of the " + d.n) + " published tags can be changed without a password" + (d.wanOpen ? ", and the WAN is open." : "."),
        fix: (d) => d.c === "idle" ? "Set MbsSlaveEn to 0 (SYS cfg)." : d.c === "read" ? "Close the WAN side." : "Tick Force Read Only on the tags nobody has to write. Their register type changes, so warn whoever reads them." },
      gateways: { t: "Unused PLC ports are closed", x: "PLC ports may be open for nothing", found: (d, s) => s === "ok" ? "" : "Ports set: " + d.list.map((x) => x.port).join(", ") + ". The eWon may be listening on them.",
        fix: (d) => "Set those you don't use to 0: " + d.list.map((x) => x.k).join(", ") + " (IO Servers > Global settings), then restart." },
      snmp: { t: "SNMP is off or read-only", x: "SNMP is open", found: (d, s) => s === "ok" ? "" : (d.write ? "SNMP can change values." : "SNMP can be read.") + (d.easy ? " The community name is public or private, the first ones tried." : ""), fix: () => "Delete the SNMP communities you don't use, and untick Write." },
      opcua: { t: "OPC UA is off or encrypted", x: "OPC UA is open", found: (d, s) => s === "ok" ? "OPC UA server off." : d.weak ? "The server accepts unencrypted or outdated connections." : "The server is on.", fix: (d) => d.weak ? "Set OpcuaPolicyNoneEn and OpcuaPolicyBasic256En to 0 (SYS cfg)." : "Check that the login type isn't Anonymous, or turn the server off." },
      usbip: { t: "USB over IP is off", x: "USB over IP is on", found: (d, s) => s === "warn" ? "UsbIPEnable is 1." : "", fix: () => "Set UsbIPEnable to 0 (COM cfg), except while using it." },
      ntprelay: { t: "The time server is off", x: "The time server is on", found: (d, s) => s === "warn" ? "NTPRelayEnable is 1: the eWon gives the time to the machines." : "", fix: () => "Set NTPRelayEnable to 0 (SYS cfg) if no machine uses it." },
      ioserv: { t: "No IO server runs for nothing", x: "An IO server runs for nothing", found: (d, s) => s === "warn" ? "On without any tag: " + d.idle.join(", ") + "." : "", fix: () => "Untick the topics of this IO server." },
      ports: { t: "The port test finds nothing unexpected", found: () => "Run the command at the bottom of this page, from the LAN and from the WAN." },
      t2mkey: { t: "The Talk2M key isn't readable", x: "A Talk2M key is readable", found: (d, s) => s === "ok" ? "" : d.c === "vpn" ? "VPNSecretKey is in clear in the backup." : "T2MKey, the account's registration key, is in the backup.", fix: (d) => d.c === "vpn" ? "Delete this file and register the eWon on Talk2M again." : "Renew the global registration key in eCatcher." },
      t2m2fa: { t: "Talk2M asks for a second code at login", found: () => "eCatcher, Account > Security policy." },
      t2mfw: { t: "The Talk2M firewall is on High", found: () => "eCatcher, the eWon's properties, LAN & Firewall: only the declared devices can be reached." },
      t2musers: { t: "Talk2M has one account per person, none left over", found: () => "eCatcher, Users: remove the people who have left." },
      ecatcher: { t: "eCatcher is 7.1.3 or later on every PC", found: () => "Up to 7.1.2, it ships a vulnerable Java (Java4Shell, CVE-2026-114938)." },
      secrets: { t: "The script holds no password", x: "The script holds passwords",
        found: (d, s) => s === "ok" ? "" : d.list.map((x) => ({ t2m: "Talk2M login and password", t2mkey: "Talk2M activation key", pwd: "password", pin: "PIN code" })[x.kind] + " on line " + x.line).join(", ").replace(/^./, (c) => c.toUpperCase()) + ".",
        fix: (d) => "Change these secrets: anyone who opens the script reads them." + (d.list.some((x) => x.kind === "t2m") ? " For Talk2M, pass an activation key to T2MCFG instead, and try it on a spare eWon first." : "") },
      reopen: { t: "The script doesn't undo the settings", x: "The script undoes the settings", found: (d, s) => s === "ok" ? "" : "It sets " + byParam(d.list).map((g) => g.param + " to " + g.literal + " (" + (g.lines.length > 1 ? "lines " : "line ") + lines(g.lines, "and") + ")").join(", ") + ". Fixing it on the web page won't last.", fix: () => "Fix these lines first, then the settings." },
      remote: { t: "No other device drives the eWon's settings", x: "Another device can drive the eWon's settings", found: (d, s) => s === "ok" ? "" : "The script changes these from variables: " + d.list.join(", ") + ". Whoever controls the PLC may control the eWon.", fix: () => "Have the script refuse unexpected values, or drop the settings nobody changes." },
      http: { t: "The script only talks over encrypted links", x: "The script uses unencrypted links", found: (d, s) => s === "ok" ? "" : d.count + " http:// addresses in the script" + (d.hosts.length ? " (" + d.hosts.slice(0, 3).join(", ") + ")" : "") + ": passwords sent there travel in clear.", fix: () => "Use https:// if the device can. Otherwise, keep it on the machine LAN only." },
      fw: { t: "The firmware has the March 2026 fixes", x: "The firmware is too old", found: (d, s) => s === "ask" ? (d.bad ? "This version number isn't recognised." : "The backup doesn't say which firmware runs on it.") : s === "bad" ? d.v + " is older than " + d.min + ": code can be run on it without logging in (CVE-2026-25823)." : d.v + ".",
        fix: (d, s) => s === "ask" ? "Type it in the Firmware box above." : "Update to " + (d.min || "15.0s4") + " or later." },
      sdusb: { t: "An SD card or USB stick can't reconfigure it", x: "An SD card or USB stick can reconfigure it", found: (d, s) => s === "warn" ? join(d.list, "and") + (d.list.length > 1 ? " are" : " is") + " on: whoever opens the cabinet can load a configuration." : "", fix: (d) => "Set " + join(d.list, "and") + " to 0 (COM cfg), or lock the cabinet." },
      file: { t: "The backup file can't be misused", x: "The backup file holds readable secrets", found: (d, s) => s === "ok" ? (d.replaced ? "Passwords replaced by the Backup Cleaner." : "") : "It holds " + join([d.nClear ? d.nClear + " password" + (d.nClear > 1 ? "s" : "") + " in clear" : "", d.nOld ? d.nOld + " encrypted with the old key, the same for all eWons" : "", d.keys.length ? "a private key (" + d.keys.join(", ") + ")" : ""].filter(Boolean), "and") + ".", fix: () => "Keep it off email and shared folders, and delete the copies." },
      addon: { t: "Java add-ons ask for a login", found: (d, s) => s === "ok" ? "No Java add-on in the backup." : "Found: " + d.list.join(", ") + ". Open its page in a private window: it must ask for a password." },
      clock: { t: "The clock is set by a time server", x: "The clock isn't set by a time server", found: (d, s) => s === "warn" ? "NtpEnable is 0: the log dates can't be trusted." : d.tz ? "Time zone: " + d.tz + "." : "", fix: () => "Set NtpEnable to 1 (SYS cfg)." }
    },
    fr: {
      adm: { t: "Le mot de passe adm est solide et propre à cet eWon", x: "Le mot de passe adm est celui d'usine",
        found: (d) => d.c === "cleaned" ? "Remplacé par le Backup Cleaner : cette page ne peut pas juger le vrai." : d.c === "default" ? "Dans ce fichier, le mot de passe d'adm est adm, celui d'usine." : d.c === "clear" ? "Il est en clair dans ce fichier." : d.c === "old" || d.c === "enc" ? "Il est chiffré dans le backup : cette page ne peut pas le juger." : "config.txt n'est pas dans ce fichier.",
        fix: (d, s) => s === "warn" ? "Changez-le. Si ce backup est passé par le Backup Cleaner, cochez la case sous la zone de dépôt." : "" },
      users: { t: "Chaque personne a son propre compte", x: "Les comptes sont partagés ou ont trop de droits",
        found: (d, s) => s === "ok" ? d.n + " comptes." : d.c === "one" ? "Un seul compte, « " + d.login + " » : le journal ne dit pas qui a fait quoi." : "Les " + d.n + " comptes ont tous les droits.",
        fix: () => "Créez un compte par personne, avec seulement les droits nécessaires." },
      pages: { t: "Les pages de l'eWon demandent un mot de passe", x: "Les pages de l'eWon s'ouvrent sans mot de passe", found: (d, s) => s === "bad" ? "SecureUsr est à 0 : les pages utilisateur s'ouvrent sans mot de passe." : "", fix: () => "Mettez SecureUsr à 1 (SYS cfg)." },
      idle: { t: "La page web se déconnecte toute seule", x: "La page web ne se déconnecte jamais", found: (d, s) => s === "warn" ? "LogoutOnIdle est à 0 : une session oubliée reste ouverte." : "", fix: () => "Mettez LogoutOnIdle à 1 (SYS cfg)." },
      cors: { t: "Aucun autre site web ne peut appeler l'eWon", x: "Un autre site web peut appeler l'eWon", found: (d, s) => s === "ok" ? "" : "CORSAllowedHosts autorise : " + d.v, fix: () => "Videz CORSAllowedHosts (SYS cfg), sauf si une application web en a besoin." },
      logins: { t: "Aucune tentative d'intrusion dans le journal", x: "Échecs de connexion répétés dans le journal", found: (d, s) => d.fails + " connexions ratées, " + d.oks + " réussies. " + (s === "warn" ? "Jusqu'à " + d.worst + " échecs de suite." : "Jamais plus de " + d.worst + " échecs de suite."),
        fix: () => "Cherchez qui a essayé, et changez les mots de passe si personne ne sait." },
      wan: { t: "Le côté WAN est fermé", x: (d) => d.c === "needed" ? "Le côté WAN est ouvert, nécessaire ici" : "Le côté WAN est ouvert",
        found: (d, s) => s !== "ok" ? (d.c === "plain" ? "WANItfProt est à 2 : tout peut entrer par le WAN, et rien dans ce backup ne semble en avoir besoin." : "WANItfProt est à 2, nécessaire ici pour " + join([d.ports.length ? "la redirection du port " + join(d.ports, "et") : "", d.natWan ? "le NAT 1:1" : ""].filter(Boolean), "et") + (d.c === "inet" ? ". Mais ce WAN peut être joignable depuis Internet (4G, ADSL ou adresse publique)." : ".")) : "WANItfProt est à " + d.v + " : seuls le VPN et les réponses entrent" + (d.v === "3" ? ", plus le ping." : "."),
        fix: (d) => d.c === "needed" ? "Gardez-le, mais demandez à l'IT du client de n'autoriser que les PC qui en ont besoin." + (d.natWan ? "" : " Si ces PC peuvent passer par Talk2M, mettez ProxyExtItf à 2 et WANItfProt à 1.")
          : (d.c === "inet" ? "Faites passer cet accès par le VPN" + (d.natWan ? "" : " (ProxyExtItf à 2)") + ", puis mettez WANItfProt à 1 (COM cfg)." : "Mettez WANItfProt à 1 (COM cfg) et redémarrez.") + (d.lines.length ? " Corrigez d'abord le script BASIC (" + (d.lines.length > 1 ? "lignes " : "ligne ") + lines(d.lines, "et") + ") : il le remet à 2." : "") +
            (d.c === "plain" && (d.modbus || d.swap) ? " Gardez 2 seulement si " + join([d.modbus ? "le client lit le Modbus TCP par l'adresse WAN" : "", d.swap ? "le script bascule la redirection sur le WAN" : ""].filter(Boolean), "ou si") + "." : "") },
      fwd: { t: "Aucune machine n'est exposée sur le WAN", x: "Une machine est exposée sur le WAN",
        found: (d, s) => s === "ok" ? (d.list.length ? "Le port " + fwd(d.list, " mène à ") + ", par le VPN uniquement." : "Aucune redirection de port.") : (d.natWan ? "Le NAT 1:1 est activé sur le WAN. " : "") + (d.list.length && !d.vpn ? "Depuis le WAN, le port " + fwd(d.list, " mène à ") + ". " : "") + (d.wanOpen ? "" : "Pour l'instant, la protection WAN le bloque."),
        fix: (d, s) => s === "warn" && d.wanOpen ? "Si cet accès sert, demandez à l'IT du client de n'autoriser que les PC qui en ont besoin. Sinon, supprimez-le." : d.natWan ? "Mettez NAT11Itf à 0 ou 1 (COM cfg)." : "Mettez ProxyExtItf à 2 pour que ça ne passe que par le VPN, ou supprimez la règle." },
      out: { t: "Les machines du LAN ne sortent pas sur Internet", x: "Les machines du LAN sortent sur Internet", found: (d, s) => s === "warn" ? "FwrdToWAN est à 1 : toutes les machines derrière l'eWon peuvent sortir par lui." : "", fix: () => "Mettez FwrdToWAN à 0 (COM cfg), sauf si une machine en a besoin." },
      tf: { t: "Le transfert transparent demande un mot de passe", x: "Le transfert transparent ne demande pas de mot de passe", found: (d, s) => s === "bad" ? "RTEnAuthRt est à 0." : "", fix: () => "Mettez RTEnAuthRt à 1 (COM cfg)." },
      nets: { t: "Le LAN et le WAN sont deux réseaux distincts", x: "Le LAN et le WAN sont sur le même réseau", found: (d) => "LAN " + d.lan + ", WAN " + d.wan + ".", fix: () => "Donnez deux plages d'adresses différentes au LAN de la machine et au réseau du client." },
      wifi: { t: "Le Wi-Fi est chiffré", x: "Le Wi-Fi est mal chiffré", found: (d, s) => !d.used ? "Aucun réseau Wi-Fi configuré." : s === "bad" ? (d.sec === "1" ? "WifiSec est à 1 : aucun chiffrement." : "WifiSec est à 3 : WEP, cassé depuis longtemps.") : "", fix: () => "Mettez WifiSec à 2, WPA/WPA2 (COM cfg)." },
      relay: { t: "Rien n'est relayé en clair", x: "Des données sont peut-être relayées en clair", found: (d, s) => s === "ok" ? "" : "Le port LAN " + fwd(d.list, " sort vers ") + ", un port qui n'est pas chiffré d'office.", fix: () => "Utilisez un port chiffré si la machine sait le faire. Sinon, un compte dédié avec peu de droits." },
      ftp: { t: "Le FTP est fermé", x: "Le FTP est ouvert", found: (d, s) => s === "ok" ? "ClosedDevice est à " + d.v + "." : d.missing ? "ClosedDevice n'est pas dans le backup : les anciens firmwares laissent le FTP ouvert." : "ClosedDevice est à " + d.v + " : le FTP est ouvert côté " + join(d.where, "et") + ", et envoie les mots de passe en clair.",
        fix: (d) => "Mettez ClosedDevice à " + d.set + " (COM cfg) et redémarrez. Ne rouvrez le FTP que pour un backup ou une mise à jour." },
      ebuddy: { t: "eBuddy demande un mot de passe", x: "eBuddy ne demande pas de mot de passe", found: (d, s) => s === "warn" ? "eBuddyAuth est à " + d.v + "." : "", fix: () => "Mettez eBuddyAuth à 1 (COM cfg)." },
      modbus: { t: "Personne ne peut écrire en Modbus TCP", x: "N'importe qui peut utiliser Modbus TCP",
        found: (d, s) => d.c === "off" ? "Serveur Modbus TCP désactivé." : d.c === "idle" ? "Le serveur est actif mais ne publie aucun tag." : d.c === "read" ? d.n + " tags publiés, tous en lecture seule" + (s === "warn" ? ", mais le WAN est ouvert." : ".") : (d.w === d.n ? "Les " + d.n : d.w + " des " + d.n) + " tags publiés sont modifiables sans mot de passe" + (d.wanOpen ? ", et le WAN est ouvert." : "."),
        fix: (d) => d.c === "idle" ? "Mettez MbsSlaveEn à 0 (SYS cfg)." : d.c === "read" ? "Fermez le côté WAN." : "Cochez Force Read Only sur les tags que personne ne doit écrire. Leur type de registre change : prévenez ceux qui les lisent." },
      gateways: { t: "Les ports automates inutilisés sont fermés", x: "Des ports automates sont peut-être ouverts pour rien", found: (d, s) => s === "ok" ? "" : "Ports réglés : " + d.list.map((x) => x.port).join(", ") + ". L'eWon y écoute peut-être.",
        fix: (d) => "Mettez à 0 ceux qui ne servent pas : " + d.list.map((x) => x.k).join(", ") + " (IO Servers > Global settings), puis redémarrez." },
      snmp: { t: "Le SNMP est désactivé ou en lecture seule", x: "Le SNMP est ouvert", found: (d, s) => s === "ok" ? "" : (d.write ? "Le SNMP peut modifier des valeurs." : "Le SNMP peut être lu.") + (d.easy ? " La communauté s'appelle public ou private, les premières essayées." : ""), fix: () => "Supprimez les communautés SNMP inutiles et décochez l'écriture." },
      opcua: { t: "L'OPC UA est désactivé ou chiffré", x: "L'OPC UA est ouvert", found: (d, s) => s === "ok" ? "Serveur OPC UA désactivé." : d.weak ? "Le serveur accepte des connexions non chiffrées ou dépassées." : "Le serveur est actif.", fix: (d) => d.weak ? "Mettez OpcuaPolicyNoneEn et OpcuaPolicyBasic256En à 0 (SYS cfg)." : "Vérifiez que le type de connexion n'est pas Anonymous, ou désactivez le serveur." },
      usbip: { t: "L'USB à distance est désactivé", x: "L'USB à distance est actif", found: (d, s) => s === "warn" ? "UsbIPEnable est à 1." : "", fix: () => "Mettez UsbIPEnable à 0 (COM cfg) quand vous ne vous en servez pas." },
      ntprelay: { t: "Le serveur d'heure est désactivé", x: "Le serveur d'heure est actif", found: (d, s) => s === "warn" ? "NTPRelayEnable est à 1 : l'eWon donne l'heure aux machines." : "", fix: () => "Mettez NTPRelayEnable à 0 (SYS cfg) si aucune machine ne l'utilise." },
      ioserv: { t: "Aucun IO server ne tourne pour rien", x: "Un IO server tourne pour rien", found: (d, s) => s === "warn" ? "Actif sans aucun tag : " + d.idle.join(", ") + "." : "", fix: () => "Décochez les topics de cet IO server." },
      ports: { t: "Le test des ports ne trouve rien d'anormal", found: () => "Lancez la commande en bas de cette page, depuis le LAN puis depuis le WAN." },
      t2mkey: { t: "La clé Talk2M n'est pas lisible", x: "Une clé Talk2M est lisible", found: (d, s) => s === "ok" ? "" : d.c === "vpn" ? "VPNSecretKey est en clair dans le backup." : "T2MKey, la clé d'enregistrement du compte, est dans le backup.", fix: (d) => d.c === "vpn" ? "Supprimez ce fichier et réenregistrez l'eWon sur Talk2M." : "Renouvelez la clé d'enregistrement globale dans eCatcher." },
      t2m2fa: { t: "Talk2M demande un second code à la connexion", found: () => "eCatcher, Account > Security policy." },
      t2mfw: { t: "Le pare-feu Talk2M est sur High", found: () => "eCatcher, propriétés de l'eWon, LAN & Firewall : seuls les appareils déclarés sont joignables." },
      t2musers: { t: "Talk2M a un compte par personne, aucun oublié", found: () => "eCatcher, Users : supprimez les personnes parties." },
      ecatcher: { t: "eCatcher est en 7.1.3 ou plus sur chaque PC", found: () => "Jusqu'à la 7.1.2, il contient un Java vulnérable (Java4Shell, CVE-2026-114938)." },
      secrets: { t: "Le script ne contient aucun mot de passe", x: "Le script contient des mots de passe",
        found: (d, s) => s === "ok" ? "" : d.list.map((x) => ({ t2m: "identifiant et mot de passe Talk2M", t2mkey: "clé d'activation Talk2M", pwd: "mot de passe", pin: "code PIN" })[x.kind] + " à la ligne " + x.line).join(", ").replace(/^./, (c) => c.toUpperCase()) + ".",
        fix: (d) => "Changez ces secrets : qui ouvre le script les lit." + (d.list.some((x) => x.kind === "t2m") ? " Pour Talk2M, donnez plutôt une clé d'activation à T2MCFG, en essayant d'abord sur un eWon de réserve." : "") },
      reopen: { t: "Le script ne défait pas les réglages", x: "Le script défait les réglages", found: (d, s) => s === "ok" ? "" : "Il met " + byParam(d.list).map((g) => g.param + " à " + g.literal + " (" + (g.lines.length > 1 ? "lignes " : "ligne ") + lines(g.lines, "et") + ")").join(", ") + ". Corriger sur la page web ne tiendra pas.", fix: () => "Corrigez d'abord ces lignes, puis les réglages." },
      remote: { t: "Aucun autre appareil ne pilote les réglages", x: "Un autre appareil peut piloter les réglages", found: (d, s) => s === "ok" ? "" : "Le script change ceux-ci à partir de variables : " + d.list.join(", ") + ". Qui contrôle l'automate contrôle peut-être l'eWon.", fix: () => "Faites refuser les valeurs inattendues par le script, ou retirez les réglages que personne ne change." },
      http: { t: "Le script ne parle que par des liens chiffrés", x: "Le script utilise des liens non chiffrés", found: (d, s) => s === "ok" ? "" : d.count + (d.count > 1 ? " adresses" : " adresse") + " http:// dans le script" + (d.hosts.length ? " (" + d.hosts.slice(0, 3).join(", ") + ")" : "") + " : les mots de passe y passent en clair.", fix: () => "Passez en https:// si l'appareil sait le faire. Sinon, gardez cet échange sur le LAN de la machine." },
      fw: { t: "Le firmware contient les correctifs de mars 2026", x: "Le firmware est trop ancien", found: (d, s) => s === "ask" ? (d.bad ? "Ce numéro de version n'est pas reconnu." : "Le backup ne dit pas quel firmware tourne.") : s === "bad" ? d.v + " est plus ancien que " + d.min + " : on peut y exécuter du code sans se connecter (CVE-2026-25823)." : d.v + ".",
        fix: (d, s) => s === "ask" ? "Tapez-le dans la case Firmware ci-dessus." : "Passez en " + (d.min || "15.0s4") + " ou plus." },
      sdusb: { t: "Une carte SD ou une clé USB ne peut pas le reconfigurer", x: "Une carte SD ou une clé USB peut le reconfigurer", found: (d, s) => s === "warn" ? join(d.list, "et") + (d.list.length > 1 ? " sont actifs" : " est actif") + " : qui ouvre l'armoire peut charger une configuration." : "", fix: (d) => "Mettez " + join(d.list, "et") + " à 0 (COM cfg), ou fermez l'armoire à clé." },
      file: { t: "Le fichier de backup est sans danger", x: "Le fichier de backup contient des secrets lisibles", found: (d, s) => s === "ok" ? (d.replaced ? "Mots de passe remplacés par le Backup Cleaner." : "") : "Il contient " + join([d.nClear ? d.nClear + " mot" + (d.nClear > 1 ? "s" : "") + " de passe en clair" : "", d.nOld ? d.nOld + " chiffrés avec l'ancienne clé, commune à tous les eWon" : "", d.keys.length ? "une clé privée (" + d.keys.join(", ") + ")" : ""].filter(Boolean), "et") + ".", fix: () => "Ne l'envoyez pas par mail, ne le laissez pas dans un dossier partagé, et supprimez les copies." },
      addon: { t: "Les add-ons Java demandent un mot de passe", found: (d, s) => s === "ok" ? "Aucun add-on Java dans le backup." : "Trouvé : " + d.list.join(", ") + ". Ouvrez sa page en navigation privée : elle doit demander un mot de passe." },
      clock: { t: "L'heure est réglée par un serveur", x: "L'heure n'est pas réglée par un serveur", found: (d, s) => s === "warn" ? "NtpEnable est à 0 : les dates du journal ne sont pas fiables." : d.tz ? "Fuseau horaire : " + d.tz + "." : "", fix: () => "Mettez NtpEnable à 1 (SYS cfg)." }
    }
  };
  const ORDER = ["bad", "warn", "ask", "ok", "na"];
  let U = UI[lang];

  /* ---------- state ---------- */
  const items = [];   // { id, label, dv, fw, ticks, demo } or { id, label, error }
  let seq = 0;

  function results(it) {
    return EwonCheck.evaluate(it.dv, it.fw, $("#ck-cleaned").checked).map((c) => {
      const P = POINTS[lang][c.id];
      const s = c.s === "ask" && it.ticks.has(c.id) ? "ok" : c.s;
      const show = c.s !== "na";
      return { id: c.id, group: c.group, s, asked: c.s === "ask" && c.id !== "fw", title: (c.s === "bad" || c.s === "warn") && P.x ? (typeof P.x === "function" ? P.x(c.d) : P.x) : P.t,
               found: show && P.found ? P.found(c.d, c.s) : "", fix: show && c.s !== "ok" && P.fix ? P.fix(c.d, c.s) : "" };
    });
  }
  const tally = (res) => { const n = { bad: 0, warn: 0, ask: 0, ok: 0, na: 0 }; res.forEach((r) => n[r.s]++); return n; };
  const ledOf = (n) => n.bad ? "red" : n.warn ? "amber" : n.ask ? "" : "on";
  const nameOf = (it) => it.demo ? U.example : it.dv.name || U.unnamed;

  /* ---------- rendering ---------- */
  const MARK = { bad: "✕", warn: "!", ok: "✓", na: "–" };
  const LED = { bad: "red", warn: "amber", ok: "on", ask: "ask", na: "" };

  // parameter names, versions, addresses and file names in monospace
  const CODE = /(\d+(?:\.\d+){3}(?::\d+)?|\d+\.\d+s\d+|[\w.-]+\.(?:txt|bas|pem|jar)\b|\b[A-Za-z][A-Za-z0-9]{4,}\b)/;
  const isCode = (w) => /^\d|\./.test(w) || w === "T2MCFG" || (/[a-z]/.test(w) && (w.match(/[A-Z]/g) || []).length > 1 && !/^(Talk2M|Java4Shell|PowerShell)$/.test(w));
  const rich = (t) => t.split(CODE).map((p, i) => i % 2 && isCode(p) ? el("code", {}, p) : p);

  function row(it, r) {
    const mark = r.asked
      ? el("input", { type: "checkbox", class: "ck-box", "aria-label": r.title, checked: it.ticks.has(r.id), onchange: (e) => { e.target.checked ? it.ticks.add(r.id) : it.ticks.delete(r.id); draw(it); } })
      : el("span", { class: "ck-mark " + r.s, role: "img", "aria-label": U.st[r.s] }, MARK[r.s] || "");
    return el("li", { class: "ck-row", id: "ck-" + it.id + "-" + r.id },
      mark,
      el("div", {},
        el("p", { class: "ck-t" }, el("strong", {}, r.title), " ", el("span", { class: "ck-g" }, U.groups[r.group])),
        r.found ? el("p", { class: "ck-f" }, rich(r.found)) : null,
        r.fix ? el("p", { class: "ck-x" }, el("b", {}, U.fix), " ", rich(r.fix)) : null));
  }

  function goTo(it, id) {
    const n = document.getElementById("ck-" + it.id + "-" + id);
    if (!n) return;
    const det = n.closest("details");
    if (det) { det.open = true; it.open.add(det.dataset.s); }
    n.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    n.classList.remove("ck-hit"); void n.offsetWidth; n.classList.add("ck-hit");
  }

  // body of a card, redrawn when a box is ticked or the firmware typed (the firmware box itself stays put)
  function draw(it) {
    const res = results(it), n = tally(res);
    const focus = document.activeElement && it.body.contains(document.activeElement) ? document.activeElement.closest(".ck-row") : null;
    const focusId = focus ? focus.id : "";

    it.led.className = "led " + ledOf(n);
    it.counts.replaceChildren(...["bad", "warn", "ask", "ok"].map((s) =>
      el("div", { class: "ck-n " + s }, el("b", {}, n[s]), el("span", {}, U.st[s]))));

    const panel = el("div", { class: "ck-panel" }, ["acc", "wan", "srv", "t2m", "bas", "dev"].map((g) =>
      el("div", { class: "ck-bank" }, el("span", {}, U.groups[g]),
        el("div", {}, res.filter((r) => r.group === g).map((r) => el("button", { type: "button", title: r.title + " : " + U.st[r.s], "aria-label": r.title + ": " + U.st[r.s], onclick: () => goTo(it, r.id) },
          el("span", { class: "led " + LED[r.s] })))))));

    const secs = ORDER.filter((s) => n[s]).map((s) => {
      const list = el("ul", { class: "ck-list" }, res.filter((r) => r.s === s).map((r) => row(it, r)));
      const head = U.st[s] + " (" + n[s] + ")";
      if (s === "ok" || s === "na") {
        const d = el("details", { class: "ck-sec", "data-s": s, open: it.open.has(s) }, el("summary", {}, head), list);
        d.addEventListener("toggle", () => { d.open ? it.open.add(s) : it.open.delete(s); });
        return d;
      }
      return el("section", { class: "ck-sec" }, el("h3", {}, head), U.stHint[s] ? el("p", { class: "ck-hint" }, U.stHint[s]) : null, list);
    });
    it.body.replaceChildren(panel, ...secs);
    if (focusId) { const r = document.getElementById(focusId); const b = r && r.querySelector("input"); if (b) b.focus({ preventScroll: true }); }
    drawFleet();
  }

  function reportText(it) {
    const res = results(it), n = tally(res);
    const d = new Date(), date = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    const out = [U.title + " : " + nameOf(it) + ", " + date, it.label + (it.fw ? ", " + U.fw + " " + it.fw : "") + ($("#ck-cleaned").checked ? ", " + U.cleanedShort : ""),
      ["bad", "warn", "ask", "ok"].map((s) => U.st[s] + " " + n[s]).join(", ")];
    const box = { bad: "[X]", warn: "[!]", ask: "[ ]", ok: "[v]", na: "[-]" };
    for (const s of ORDER) {
      if (!n[s]) continue;
      out.push("", U.st[s].toUpperCase());
      for (const r of res.filter((x) => x.s === s)) {
        out.push(box[s] + " " + r.title);
        if (r.found) out.push("    " + r.found);
        if (r.fix) out.push("    " + U.fix + " " + r.fix);
      }
    }
    return out.join("\n");
  }
  async function copy(text, btn, label) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const ta = el("textarea", { class: "sr" }); ta.value = text; document.body.append(ta); ta.select();
      try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
      ta.remove();
    }
    btn.textContent = ok ? U.copied : U.copyFail;
    setTimeout(() => { btn.textContent = label(); }, 1800);
  }

  function card(it) {
    const x = el("button", { type: "button", class: "ew-x", title: U.remove, "aria-label": U.remove, onclick: () => { items.splice(items.indexOf(it), 1); render(); } }, "✕");
    if (it.error) {
      return el("div", { class: "ew-card" },
        el("div", { class: "ew-head" }, el("span", { class: "led red", "aria-hidden": "true" }), el("span", { class: "name" }, it.label), el("span", { class: "spacer" }), x),
        el("div", { class: "ew-msg err" }, U[it.error] + (it.detail || "")));
    }
    it.led = el("span", { class: "led", "aria-hidden": "true" });
    it.counts = el("div", { class: "ck-counts", "aria-live": "polite" });
    it.body = el("div", { class: "ck-body" });
    const fw = el("input", { type: "text", id: "ck-fw-" + it.id, value: it.fw, placeholder: U.fwPh, autocomplete: "off", spellcheck: "false" });
    fw.addEventListener("input", () => { it.fw = fw.value; draw(it); });
    const cp = el("button", { type: "button", class: "btn ghost small", onclick: () => copy(reportText(it), cp, () => U.report) }, U.report);
    const pr = canPrint ? el("button", { type: "button", class: "btn ghost small", onclick: () => printOnly(it) }, U.print) : null;
    it.node = el("article", { class: "ew-card ck-card" },
      el("div", { class: "ew-head" }, it.led, el("strong", { class: "ck-name" }, nameOf(it)),
        it.demo ? null : el("span", { class: "chip" }, it.label), el("span", { class: "spacer" }), x),
      el("div", { class: "ck-top" }, it.counts,
        el("div", { class: "field ck-fw" }, el("label", { for: "ck-fw-" + it.id }, U.fw), fw,
          el("span", { class: "hint" }, U.fwHint(it.dv.fw && it.dv.fw.file)))),
      it.body,
      el("div", { class: "ew-foot" }, cp, pr));
    draw(it);
    return it.node;
  }

  function drawFleet() {
    const ok = items.filter((i) => !i.error);
    const box = $("#ck-fleet");
    if (ok.length < 2) { box.replaceChildren(); return; }
    box.replaceChildren(el("h2", {}, U.fleet), el("div", { class: "table-scroll" }, el("table", { class: "ck-table" },
      el("thead", {}, el("tr", {}, el("th", { scope: "col" }, U.device), ["bad", "warn", "ask", "ok"].map((s) => el("th", { scope: "col" }, U.st[s])))),
      el("tbody", {}, ok.map((it) => {
        const n = tally(results(it));
        return el("tr", {}, el("td", {}, el("span", { class: "led " + ledOf(n), "aria-hidden": "true" }), " ",
          el("button", { type: "button", class: "ck-link", onclick: () => it.node.scrollIntoView({ block: "start" }) }, nameOf(it))),
          ["bad", "warn", "ask", "ok"].map((s) => el("td", {}, n[s])));
      })))));
  }

  function render() {
    $("#ck-list").replaceChildren(...items.map(card));
    drawFleet();
    drawTest();
  }

  /* ---------- printing (not offered inside a sandboxed frame, where it does nothing) ---------- */
  const canPrint = (() => { try { return window.self === window.top; } catch (e) { return false; } })();
  function printOnly(it) {
    const was = [...it.node.querySelectorAll("details")].map((d) => [d, d.open]);
    was.forEach(([d]) => { d.open = true; });
    document.body.classList.add("ck-printing");
    it.node.classList.add("ck-print");
    const done = () => { document.body.classList.remove("ck-printing"); it.node.classList.remove("ck-print"); was.forEach(([d, o]) => { d.open = o; }); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
  }

  /* ---------- port test command ---------- */
  let ipTyped = false;
  function drawTest() {
    const last = [...items].reverse().find((i) => !i.error && i.dv.com);
    const t = EwonCheck.portTest(last && last.dv);
    const inp = $("#ck-ip");
    if (!ipTyped) inp.value = t.ip || "192.168.0.14";
    const ip = /^[\w.:-]+$/.test(inp.value.trim()) ? inp.value.trim() : "192.168.0.14";
    const list = t.ports.map(([p, n]) => "'" + p + "'='" + (U.ports[n] || n) + "'").join("; ");
    $("#ck-cmd").textContent = "$ip = '" + ip + "'\n$ports = [ordered]@{ " + list + " }\n" +
      "foreach ($p in $ports.Keys) { $c = New-Object Net.Sockets.TcpClient; try { $o = $c.ConnectAsync($ip, [int]$p).Wait(1000) } catch { $o = $false }; $c.Close(); '{0,6}  {1,-18} {2}' -f $p, $ports[$p], $(if ($o) { '" + U.open + "' } else { '" + U.closed + "' }) }";
  }
  $("#ck-ip").addEventListener("input", () => { ipTyped = true; drawTest(); });
  $("#ck-copy").addEventListener("click", (e) => copy($("#ck-cmd").textContent, e.currentTarget, () => U.copy));

  /* ---------- loading ---------- */
  function add(label, files, demo) {
    const dv = EwonCheck.readDevice(files);
    if (!dv) { items.unshift({ id: ++seq, label, error: "errEmpty" }); return; }
    items.unshift({ id: ++seq, label, dv, fw: dv.fw ? dv.fw.value : "", ticks: new Set(), open: new Set(), demo: !!demo });
  }
  async function handle(list) {
    const loose = [];
    for (const f of list) {
      try {
        for (const r of await EwonCheck.open(f.name, new Uint8Array(await f.arrayBuffer()))) {
          if (r.loose) loose.push(r.loose); else add(r.label, r.files);
        }
      } catch (e) {
        items.unshift(e.message === "format" ? { id: ++seq, label: f.name, error: "errFormat" } : { id: ++seq, label: f.name, error: "errRead", detail: e.message });
      }
    }
    if (loose.length) add(loose.map((x) => x.name).join(" + "), loose);
    ipTyped = false;
    render();
  }
  $("#ck-files").addEventListener("change", (e) => { const l = [...e.target.files]; e.target.value = ""; handle(l); });
  $("#ck-cleaned").addEventListener("change", () => items.forEach((it) => { if (!it.error) draw(it); }));
  $("#ck-demo").addEventListener("click", () => { for (let i = items.length; i--;) if (items[i].demo) items.splice(i, 1); add("", EwonCheck.demo(), true); ipTyped = false; render(); });
  const drop = $("#ck-drop");
  ["dragenter", "dragover"].forEach((t) => window.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => window.addEventListener(t, (e) => { e.preventDefault(); if (t === "drop" || e.target === document.documentElement) drop.classList.remove("over"); }));
  window.addEventListener("drop", (e) => { if (!$("#ck-app").hidden && e.dataTransfer && e.dataTransfer.files.length) handle([...e.dataTransfer.files]); });

  /* ---------- language switch ---------- */
  const link = $("#ck-lang"), tools = $("#ck-tools");
  function applyLang() {
    U = UI[lang];
    document.documentElement.lang = lang;
    document.title = U.title + (tools ? ", greenserver.be" : "");
    document.querySelectorAll("[data-t]").forEach((n) => { const v = U[n.dataset.t]; if (typeof v === "string") n.textContent = v; });
    link.textContent = U.other; link.lang = link.hreflang = U.otherCode; link.href = "?lang=" + U.otherCode;
    if (tools) tools.href = lang === "fr" ? "../fr/#outils" : "../#tools";
    render();
  }
  link.addEventListener("click", (e) => {
    e.preventDefault();
    lang = U.otherCode; remember("langue", lang);
    if (tools) { try { history.replaceState(null, "", "?lang=" + lang); } catch (err) { /* file:// */ } }
    applyLang();
  });
  applyLang();

  /* ---------- padlock (on the site only: the offline version has no gate) ----------
     Keeps casual visitors out, nothing more: the code of this page is public.
     To change the password, replace HASH with the SHA-256 of "ewon-check:" followed by the new one. */
  const gate = $("#ck-gate"), app = $("#ck-app");
  if (gate) {
    const HASH = "2f6dff6939e91d2b95a12b77ae6cc1ddd7f5e07c5c02cf3e9644a5c5a2781690", KEY = "ewon-check-ok";
    const open = () => { gate.hidden = true; app.hidden = false; };
    const kept = () => { try { return sessionStorage.getItem(KEY) === HASH; } catch (e) { return false; } };
    if (kept()) open();
    $("#ck-gate-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pwd = $("#ck-pwd"), status = $("#ck-gate-status");
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ewon-check:" + pwd.value));
      const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (hex !== HASH) { status.textContent = U.pwdBad; pwd.select(); return; }
      try { sessionStorage.setItem(KEY, HASH); } catch (err) { /* private mode */ }
      pwd.value = ""; status.textContent = "";
      open();
    });
  }
})();
