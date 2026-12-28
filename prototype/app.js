const R_SAV = 0.03;
const R_DEBT = 0.07;
const R_EQ = 0.12;
const fmt = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
const fmtSigned = (n) => (n >= 0 ? "+" : "−") + fmt(Math.abs(n));

let lang = "en";
let selectedScenario = "dip";

let goal = {
  name: "Aarav's Bike",
  cost: 120000,
  months: 24,
  lump: 40000,
  sip: 3000,
  infl: 0.05,
  hasEmerg: true
};

let active = {
  allocOverride: null,
  sipOverride: null,
  targetOverride: null,
  projectedOverride: null,
  label: "Baseline glidepath",
  decisions: []
};

let journey = {
  running: false,
  pausedAt: null,
  month: 0,
  timer: null,
  stops: [6, 12, 18],
  stopMap: { 6: "rbi", 12: "rally", 18: "dip" },
  choices: {}
};

function fvMid(L, C, r, months) {
  if (months <= 0) return L;
  const yrs = Math.floor(months / 12);
  const rem = months % 12;
  let bal = L;
  for (let i = 0; i < yrs; i++) {
    bal = bal * (1 + r) + 12 * C * (1 + r * 0.5);
  }
  if (rem > 0) {
    bal = bal * (1 + r * (rem / 12)) + rem * C * (1 + r * (rem / 24));
  }
  return bal;
}

function solveSip(L, target, r, months) {
  if (months <= 0) return 0;
  let lo = 0, hi = Math.max(target / months * 2, 100000);
  for (let i = 0; i < 48; i++) {
    const m = (lo + hi) / 2;
    if (fvMid(L, m, r, months) < target) lo = m; else hi = m;
  }
  return lo;
}

function startAlloc(months, hasEmerg) {
  if (!hasEmerg || months <= 12) return { eq: 0, dt: 50, liq: 50 };
  if (months <= 24) return { eq: 35, dt: 50, liq: 15 };
  return { eq: 50, dt: 40, liq: 10 };
}

function buildSchedule(months, hasEmerg) {
  const start = startAlloc(months, hasEmerg);
  const safeEnd = { eq: 0, dt: 50, liq: 50 };
  if (months <= 12 || start.eq === 0) {
    return [{ from: 0, to: months, ...safeEnd, label: "Safe (0% Eq)" }];
  }
  if (months <= 24) {
    const mid = months - 12;
    const lockStart = months - 6;
    return [
      { from: 0, to: mid, eq: start.eq, dt: start.dt, liq: start.liq, label: "Build" },
      { from: mid, to: lockStart, eq: 20, dt: 50, liq: 30, label: "Shield" },
      { from: lockStart, to: months, ...safeEnd, label: "Lock 0% Eq" }
    ];
  }
  const p1 = months - 12;
  const p2 = months - 6;
  return [
    { from: 0, to: p1, eq: start.eq, dt: start.dt, liq: start.liq, label: "Build" },
    { from: p1, to: p2, eq: 25, dt: 50, liq: 25, label: "Shield" },
    { from: p2, to: months, ...safeEnd, label: "Lock 0% Eq" }
  ];
}

function blendedReturn(a, rDebt = R_DEBT, rSav = R_SAV, rEq = R_EQ) {
  return (a.eq / 100) * rEq + (a.dt / 100) * rDebt + (a.liq / 100) * rSav;
}

function projectGlidepath(g, sipOverride = null, allocOverride = null, rDebt = R_DEBT, rSav = R_SAV) {
  const C = sipOverride !== null ? sipOverride : g.sip;
  const sched = buildSchedule(g.months, g.hasEmerg);
  if (allocOverride) {
    return fvMid(g.lump, C, blendedReturn(allocOverride, rDebt, rSav), g.months);
  }
  let bal = g.lump;
  let mStart = 0;
  while (mStart < g.months) {
    const mEnd = Math.min(g.months, mStart + 12);
    const dur = mEnd - mStart;
    let rSum = 0;
    for (const ph of sched) {
      const ovStart = Math.max(mStart, ph.from);
      const ovEnd = Math.min(mEnd, ph.to);
      if (ovEnd > ovStart) rSum += blendedReturn(ph, rDebt, rSav) * (ovEnd - ovStart);
    }
    bal = fvMid(bal, C, rSum / dur, dur);
    mStart = mEnd;
  }
  return bal;
}

function solveGlidepathSip(g, target) {
  let lo = 0, hi = Math.max(target / g.months * 2, 100000);
  for (let i = 0; i < 48; i++) {
    const m = (lo + hi) / 2;
    if (projectGlidepath(g, m) < target) lo = m; else hi = m;
  }
  return lo;
}

function computePlan(g) {
  const target = g.cost * Math.pow(1 + g.infl, g.months / 12);
  const start = startAlloc(g.months, g.hasEmerg);
  const projSav = fvMid(g.lump, g.sip, R_SAV, g.months);
  const projDebt = fvMid(g.lump, g.sip, R_DEBT, g.months);
  const projEq = fvMid(g.lump, g.sip, R_EQ, g.months);
  const projGlide = projectGlidepath(g);
  const reqSav = solveSip(g.lump, target, R_SAV, g.months);
  const reqDebt = solveSip(g.lump, target, R_DEBT, g.months);
  const reqGlide = solveGlidepathSip(g, target);
  const sched = buildSchedule(g.months, g.hasEmerg);
  return { target, start, sched, projSav, projDebt, projEq, projGlide, reqSav, reqDebt, reqGlide };
}

function computeScenario(key, g) {
  const p = computePlan(g);
  const midMo = Math.max(6, Math.round(g.months / 2));
  const dipMo = Math.max(6, g.months - 6);
  const remDip = Math.max(1, g.months - dipMo);
  const start = p.start;

  const eq1 = (start.eq / 100) * g.lump * (1 + R_EQ * (midMo / 12)) + (start.eq / 100) * midMo * g.sip * (1 + R_EQ * (midMo / 24));
  const dt1 = (start.dt / 100) * g.lump * (1 + R_DEBT * (midMo / 12)) + (start.dt / 100) * midMo * g.sip * (1 + R_DEBT * (midMo / 24));
  const sv1 = (start.liq / 100) * g.lump * (1 + R_SAV * (midMo / 12)) + (start.liq / 100) * midMo * g.sip * (1 + R_SAV * (midMo / 24));
  const totMid = eq1 + dt1 + sv1;

  if (key === "dip") {
    const prePhase = p.sched.length >= 2 ? p.sched[p.sched.length - 2] : start;
    const postPhase = { eq: 0, dt: 50, liq: 50 };
    const monthsAfterMid = Math.max(0, dipMo - midMo);
    const eqPre = (prePhase.eq / 100) * totMid * (1 + R_EQ * (monthsAfterMid / 12)) + (prePhase.eq / 100) * monthsAfterMid * g.sip * (1 + R_EQ * (monthsAfterMid / 24));
    const dtPre = (prePhase.dt / 100) * totMid * (1 + R_DEBT * (monthsAfterMid / 12)) + (prePhase.dt / 100) * monthsAfterMid * g.sip * (1 + R_DEBT * (monthsAfterMid / 24));
    const svPre = (prePhase.liq / 100) * totMid * (1 + R_SAV * (monthsAfterMid / 12)) + (prePhase.liq / 100) * monthsAfterMid * g.sip * (1 + R_SAV * (monthsAfterMid / 24));
    const totPre = eqPre + dtPre + svPre;
    const lossGlide = eqPre * 0.15;
    const totPost = totPre - lossGlide;
    const eqOnlyPre = fvMid(g.lump, g.sip, R_EQ, dipMo);
    const lossEqOnly = eqOnlyPre * 0.15;
    const rSafe = blendedReturn(postPhase);
    const projAfterDip = fvMid(totPost, g.sip, rSafe, remDip);
    const gap = Math.max(0, p.target - projAfterDip);
    const extraMo = gap > 0 ? Math.round((gap / (remDip * (1 + rSafe * (remDip / 24)))) / 100) * 100 : 0;
    return {
      key, cls: "alert-red",
      badge: `Month ${dipMo} · Market dip (−15%)`,
      badgeHi: `Mahina ${dipMo} · Market dip (−15%)`,
      summary: start.eq > 0
        ? `Equity fell 15%. Your glidepath capped the loss at ${fmt(lossGlide)} (${((lossGlide / totPre) * 100).toFixed(1)}%) vs ${fmt(lossEqOnly)} (15%) in 100% equity.`
        : `Because your plan is already 0% equity, a 15% equity dip creates ₹0 loss for your goal.`,
      summaryHi: start.eq > 0
        ? `Market 15% gira. Aapke glidepath ne loss ${fmt(lossGlide)} tak roka (100% equity mein ${fmt(lossEqOnly)} hota).`
        : `Aapke plan mein 0% equity hai, isliye market dip ka ₹0 asar hua.`,
      oldAlloc: prePhase, newAlloc: postPhase,
      pro: `Moves remaining equity to 0% before the final ${remDip} months.`,
      con: "Gives up rebound upside if equity recovers before your goal date.",
      impact: gap > 0
        ? `Projected after dip: ${fmt(projAfterDip)}. Adding +${fmt(extraMo)}/mo for ${remDip}m OR a ${Math.ceil(gap / Math.max(g.sip, 1))} months' delay closes the ${fmt(gap)} gap.`
        : `Still on track for ${fmt(projAfterDip)} after the dip.`,
      apply: { allocOverride: postPhase, projectedOverride: projAfterDip, sipOverride: null, targetOverride: null, label: `De-risked at M${dipMo} (0% Eq)` }
    };
  }

  if (key === "rally") {
    const rem = Math.max(1, g.months - midMo);
    const eqRally = (start.eq / 100) * g.lump * (1 + 0.25 * (midMo / 12)) + (start.eq / 100) * midMo * g.sip * (1 + 0.25 * (midMo / 24));
    const totRally = eqRally + dt1 + sv1;
    const gainExtra = totRally - totMid;
    const lockAlloc = { eq: 0, dt: 60, liq: 40 };
    const rLock = blendedReturn(lockAlloc);
    const rKeep = p.sched.length >= 2 ? (blendedReturn(p.sched[p.sched.length - 2]) * 0.5 + blendedReturn(p.sched[p.sched.length - 1]) * 0.5) : blendedReturn(start);
    const projKeep = fvMid(totRally, g.sip, rKeep, rem);
    const projLocked = fvMid(totRally, g.sip, rLock, rem);
    const shortfall = Math.max(0, p.target - projLocked);
    const exactExtra = shortfall > 0 ? shortfall / (rem * (1 + rLock * (rem / 24))) : 0;
    const extraRounded = Math.round(exactExtra);
    return {
      key, cls: "alert-green",
      badge: `Month ${midMo} · Market rally (+25%) — Optional lock`,
      badgeHi: `Mahina ${midMo} · Market rally (+25%) — Optional lock`,
      summary: start.eq > 0
        ? `Equity jumped 25% to ${fmt(eqRally)}. Corpus is ${fmt(totRally)} (${fmtSigned(gainExtra)} above baseline at M${midMo}). Locking is optional.`
        : `No equity is held, so the rally does not change your ${fmt(totMid)} balance.`,
      summaryHi: start.eq > 0
        ? `Equity 25% badhkar ${fmt(eqRally)} ho gayi. Kul balance ${fmt(totRally)} hai. Lock optional hai.`
        : `Plan mein equity 0% hai, isliye balance unchanged hai.`,
      oldAlloc: start, newAlloc: lockAlloc,
      pro: `Optional lock (0/60/40): ${fmt(projLocked)} with zero equity risk.`,
      con: `Keep glidepath: ${fmt(projKeep)} (keeps equity until final 6m).`,
      impact: shortfall > 0
        ? `Compare: Keep glidepath ${fmt(projKeep)} vs Lock 0/60/40 ${fmt(projLocked)} (no equity risk). Add +${fmt(extraRounded)}/mo for ${rem}m to hit ${fmt(p.target)}.`
        : `Locked plan projects ${fmt(projLocked)} vs keep glidepath ${fmt(projKeep)}.`,
      apply: { allocOverride: lockAlloc, projectedOverride: projLocked, sipOverride: null, targetOverride: null, label: `Rally locked at M${midMo} (0/60/40)` }
    };
  }

  if (key === "inflation") {
    const remYears = Math.max(0, g.months / 12 - 1);
    const newTarget = g.cost * 1.10 * Math.pow(1 + g.infl, remYears);
    const delta = newTarget - p.target;
    const rem = Math.max(1, g.months - midMo);
    const extraSip = Math.round(delta / rem);
    const newSip = g.sip + extraSip;
    const newProj = projectGlidepath(g, newSip);
    return {
      key, cls: "alert-amber",
      badge: `Year 1 · Inflation shock (10% instead of ${(g.infl * 100).toFixed(1)}%)`,
      badgeHi: `Saal 1 · Mehangai 10% ho gayi`,
      summary: `Target rises from ${fmt(p.target)} to ${fmt(newTarget)} (+${fmt(delta)}). Engine keeps your asset risk unchanged.`,
      summaryHi: `Target ${fmt(p.target)} se badhkar ${fmt(newTarget)} (+${fmt(delta)}) ho gaya. Risk nahi badhaya.`,
      oldAlloc: start, newAlloc: start,
      pro: "Avoids chasing risky equity just to cover a higher sticker price.",
      con: `Needs an extra +${fmt(extraSip)}/mo over the next ${rem} months.`,
      impact: `Approving updates your target to ${fmt(newTarget)} and adds +${fmt(extraSip)}/mo (new SIP ${fmt(newSip)}/mo).`,
      apply: { allocOverride: null, targetOverride: newTarget, sipOverride: newSip, projectedOverride: newProj, label: `Inflation step-up (+${fmt(extraSip)}/mo)` }
    };
  }

  if (key === "rbi") {
    const rem = Math.max(1, g.months - 6);
    const impactTotal = Math.round((start.dt / 100 * 0.005 + start.liq / 100 * 0.0025) * (rem / 12) * Math.max(g.lump + g.sip * 6, 1));
    const perMo = Math.round(impactTotal / rem);
    const silent = perMo < 100;
    return {
      key, cls: "alert-blue",
      badge: "Month 6 · RBI repo cut (−50 bps)",
      badgeHi: "Mahina 6 · RBI rate cut (−50 bps)",
      summary: `Debt return dips from 7.0% to 6.5%. Estimated impact over ${rem}m is only ~${fmt(impactTotal)} (~${fmt(perMo)}/mo).`,
      summaryHi: `Debt return thoda kam hua, par asar sirf ~${fmt(perMo)}/mahina hai.`,
      oldAlloc: start, newAlloc: start,
      pro: "Avoids unnecessary switching and alert fatigue.",
      con: `Ends roughly ${fmt(impactTotal)} lower if untouched.`,
      impact: silent
        ? `Below ₹100/mo action threshold — recommended action: Hold steady (do nothing).`
        : `Impact is above ₹100/mo — consider adding +${fmt(perMo)}/mo.`,
      apply: { allocOverride: null, projectedOverride: p.projGlide - impactTotal, sipOverride: null, targetOverride: null, label: `Held steady after RBI cut` }
    };
  }

  if (key === "raise") {
    const rem = Math.max(1, g.months - midMo);
    const boostedSip = Math.round(g.sip * 1.5);
    const r2Avg = p.sched.length >= 2 ? (blendedReturn(p.sched[p.sched.length - 2]) * 0.5 + blendedReturn(p.sched[p.sched.length - 1]) * 0.5) : blendedReturn(start);
    const y1Bal = g.lump * (1 + blendedReturn(start)) + midMo * g.sip * (1 + blendedReturn(start) * (midMo / 24));
    const projRaise = fvMid(y1Bal, boostedSip, r2Avg, rem);
    const diff = projRaise - p.target;
    const normalM13 = p.sched.length >= 2 ? p.sched[p.sched.length - 2] : start;
    return {
      key, cls: "alert-green",
      badge: `Month ${midMo} · +20% salary raise`,
      badgeHi: `Mahina ${midMo} · +20% salary raise`,
      summary: `Increasing monthly SIP from ${fmt(g.sip)} to ${fmt(boostedSip)} on the normal glidepath projects ${fmt(projRaise)} (${fmtSigned(diff)} vs target).`,
      summaryHi: `Normal glidepath rakhte hue ${fmt(boostedSip)}/mo daalne par ${fmt(projRaise)} banega.`,
      oldAlloc: start, newAlloc: normalM13,
      pro: "Keeps the normal glidepath (steps to 0% equity in final 6 months) and builds cushion.",
      con: "Commits higher monthly savings out of your salary raise.",
      impact: `No early shift to 0% equity at month ${midMo}. Normal path projects ${fmt(projRaise)} (not assured).`,
      apply: { allocOverride: null, sipOverride: boostedSip, projectedOverride: projRaise, targetOverride: null, label: `Raise SIP ${fmt(boostedSip)}/mo (normal glidepath)` }
    };
  }

  const remAfter = Math.max(0, g.months - midMo - 2);
  const y1 = g.lump * (1 + blendedReturn(start)) + midMo * g.sip * (1 + blendedReturn(start) * (midMo / 24));
  const r2 = p.sched.length >= 2 ? (blendedReturn(p.sched[p.sched.length - 2]) * 0.5 + blendedReturn(p.sched[p.sched.length - 1]) * 0.5) : blendedReturn(start);
  const projJL = y1 * (1 + r2 * ((g.months - midMo) / 12)) + remAfter * g.sip * (1 + r2 * ((g.months - midMo) / 24));
  const lossVsBase = projJL - p.projGlide;
  const catchupOld = remAfter > 0 ? Math.round((Math.abs(lossVsBase) / remAfter) / 10) * 10 : 0;
  const gapTarget = Math.max(0, p.target - projJL);
  const catchupTarget = remAfter > 0 ? Math.round((gapTarget / (remAfter * (1 + r2 * 0.5)) + 10) / 10) * 10 : 0;
  return {
    key: "jobloss", cls: "alert-amber",
    badge: `Month ${midMo + 1}–${midMo + 2} · 2-month job gap`,
    badgeHi: `2 mahine SIP pause`,
    summary: `Pausing SIP for 2 months reduces projected corpus to ${fmt(projJL)} (${fmtSigned(lossVsBase)} vs baseline). No penalty from GoalPilot.`,
    summaryHi: `2 mahine pause se corpus ${fmt(projJL)} ho jaata hai (${fmtSigned(lossVsBase)}). Koi penalty nahi.`,
    oldAlloc: start, newAlloc: p.sched.length >= 2 ? p.sched[p.sched.length - 2] : start,
    pro: "Protects cash while searching for the next role, with zero penalty.",
    con: `Needs +${fmt(catchupOld)}/mo to restore old path, or ~+${fmt(catchupTarget)}/mo to reach target.`,
    impact: `Over ${remAfter}m: +${fmt(catchupOld)}/mo restores the old path (${fmt(p.projGlide)}); about +${fmt(catchupTarget)}/mo reaches ${fmt(p.target)}.`,
    apply: { allocOverride: null, projectedOverride: projJL, sipOverride: null, targetOverride: null, label: `2-mo pause logged (${fmt(projJL)})` }
  };
}

function parseRupeeToken(str) {
  if (!str) return null;
  const clean = str.toLowerCase().replace(/,/g, "").replace(/₹|rs\.?|inr/g, "").trim();
  const m = clean.match(/([\d.]+)\s*(lakh|lac|l|k|thousand)?/);
  if (!m) return null;
  let val = parseFloat(m[1]);
  if (isNaN(val)) return null;
  const unit = m[2] || "";
  if (unit === "lakh" || unit === "lac" || unit === "l") val *= 100000;
  else if (unit === "k" || unit === "thousand") val *= 1000;
  return Math.round(val);
}

function parseFromText() {
  const raw = (document.getElementById("goalText").value || "").trim();
  const t = raw.toLowerCase();
  const items = ["phone", "iphone", "bike", "scooter", "camera", "laptop", "wedding", "trip", "flat", "deposit", "course", "car", "watch", "tv", "pc"];
  const foundName = items.find(w => t.includes(w));
  const name = foundName ? ("My " + foundName.charAt(0).toUpperCase() + foundName.slice(1)) : "My Goal";

  let months = null;
  const moM = t.match(/(\d+(?:\.\d+)?)\s*(months?|mo\b|m\b|mahine|mahina)/);
  const yrM = t.match(/(\d+(?:\.\d+)?)\s*(years?|yrs?|yr\b|saal)/);
  if (moM) months = Math.round(parseFloat(moM[1]));
  else if (yrM) months = Math.round(parseFloat(yrM[1]) * 12);

  let sip = null;
  const sipSuffixM = t.match(/((?:₹|rs\.?\s*)?[\d,.]+\s*(?:lakh|lac|l|k|thousand)?)\s*(?:\/\s*mo(?:nth)?|per\s*month|pm\b|monthly|mahina)/);
  const sipPrefixM = t.match(/(?:\badd\b|\bsip\b|\bmonthly\b|\bsave\b|dal\s*sakta|daal\s*sakta|every\s*month)[^\d₹]{0,16}((?:₹|rs\.?\s*)?[\d,.]+\s*(?:lakh|lac|l|k|thousand)?)/);
  if (sipSuffixM) sip = parseRupeeToken(sipSuffixM[1]);
  else if (sipPrefixM) sip = parseRupeeToken(sipPrefixM[1]);

  let lump = null;
  const lumpM = t.match(/(?:saved|have|already|starting|initial|mere\s*paas|paas)[^\d₹]{0,18}((?:₹|rs\.?\s*)?[\d,.]+\s*(?:lakh|lac|l|k|thousand)?)/);
  if (lumpM) lump = parseRupeeToken(lumpM[1]);

  let cost = null;
  const allNums = [...t.matchAll(/(?:₹|rs\.?\s*)?([\d,]+(?:\.\d+)?)\s*(lakh|lac|l|k|thousand)?\b/g)]
    .map(m => ({ val: parseRupeeToken(m[0]) }))
    .filter(x => x.val && x.val >= 5000);
  const candidates = allNums.filter(x => x.val !== sip && x.val !== lump);
  if (candidates.length > 0) cost = candidates[0].val;

  document.getElementById("inName").value = name;
  document.getElementById("inCost").value = cost !== null ? cost : "";
  document.getElementById("inMonths").value = months !== null ? months : "";
  document.getElementById("inLump").value = lump !== null ? lump : "";
  document.getElementById("inSip").value = sip !== null ? sip : "";

  const missing = [];
  const setMiss = (id, isMiss, label) => {
    document.getElementById(id).classList.toggle("missing", isMiss);
    if (isMiss) missing.push(label);
  };
  setMiss("fCost", cost === null, "goal cost (₹)");
  setMiss("fMonths", months === null, "months/years");
  setMiss("fLump", lump === null, "starting savings (₹)");
  setMiss("fSip", sip === null, "monthly SIP (₹)");

  const fb = document.getElementById("parseFeedback");
  fb.classList.remove("hidden");
  if (missing.length > 0) {
    fb.className = "alert alert-amber";
    fb.textContent = `Please fill in the missing fields: ${missing.join(", ")}. We did not assume Aarav's numbers.`;
  } else {
    fb.className = "alert alert-green";
    fb.textContent = `Read "${name}": ${fmt(cost)}, ${months} months, ${fmt(lump)} saved, ${fmt(sip)}/mo. Confirm below to build your plan.`;
  }
  addLog(`Parsed text input for "${name}"${missing.length ? ` (missing: ${missing.join(", ")})` : ""}.`);
}

function applyParsedInputs() {
  const name = (document.getElementById("inName").value || "My Goal").trim();
  const cost = parseFloat(document.getElementById("inCost").value);
  const months = parseInt(document.getElementById("inMonths").value, 10);
  const lump = parseFloat(document.getElementById("inLump").value);
  const sip = parseFloat(document.getElementById("inSip").value);
  const hasEmerg = document.getElementById("inEmerg").checked;

  const fb = document.getElementById("parseFeedback");
  if (isNaN(cost) || cost < 1000 || isNaN(months) || months < 6 || months > 36 || isNaN(lump) || lump < 0 || isNaN(sip) || sip < 0) {
    fb.classList.remove("hidden");
    fb.className = "alert alert-red";
    fb.textContent = "Please enter valid values: cost ≥ ₹1,000, months 6–36, savings ≥ ₹0, SIP ≥ ₹0.";
    return;
  }

  goal = { ...goal, name, cost, months, lump, sip, hasEmerg };
  active = { allocOverride: null, sipOverride: null, targetOverride: null, projectedOverride: null, label: "Baseline glidepath", decisions: [] };
  syncSliders();
  renderAll();
  switchTab("plan");
  addLog(`Confirmed goal "${name}": ${fmt(cost)}, ${months}m, ${fmt(lump)} saved, ${fmt(sip)}/mo.`);
}

function loadAaravBaseline() {
  goal = { name: "Aarav's Bike", cost: 120000, months: 24, lump: 40000, sip: 3000, infl: 0.05, hasEmerg: true };
  document.getElementById("goalText").value = "I want a 1.2 lakh bike in 2 years, saved 40000 and can add 3000/mo";
  document.getElementById("inName").value = goal.name;
  document.getElementById("inCost").value = goal.cost;
  document.getElementById("inMonths").value = goal.months;
  document.getElementById("inLump").value = goal.lump;
  document.getElementById("inSip").value = goal.sip;
  document.getElementById("inEmerg").checked = true;
  ["fCost", "fMonths", "fLump", "fSip"].forEach(id => document.getElementById(id).classList.remove("missing"));
  document.getElementById("parseFeedback").classList.add("hidden");
  active = { allocOverride: null, sipOverride: null, targetOverride: null, projectedOverride: null, label: "Baseline glidepath", decisions: [] };
  syncSliders();
  renderAll();
  addLog("Loaded Aarav baseline: ₹1,20,000 bike, 24 months, ₹40,000 saved, ₹3,000/mo.");
}

function syncSliders() {
  document.getElementById("sCost").value = Math.min(300000, Math.max(20000, goal.cost));
  document.getElementById("sMo").value = Math.min(36, Math.max(6, Math.round(goal.months / 6) * 6));
  document.getElementById("sLump").value = Math.min(150000, Math.max(0, goal.lump));
  document.getElementById("sSip").value = Math.min(15000, Math.max(500, goal.sip));
  document.getElementById("sInfl").value = Math.min(12, Math.max(3, goal.infl * 100));
  document.getElementById("sEmerg").checked = goal.hasEmerg;
}

function onSliderChange() {
  goal.cost = +document.getElementById("sCost").value;
  goal.months = +document.getElementById("sMo").value;
  goal.lump = +document.getElementById("sLump").value;
  goal.sip = +document.getElementById("sSip").value;
  goal.infl = +document.getElementById("sInfl").value / 100;
  goal.hasEmerg = document.getElementById("sEmerg").checked;
  document.getElementById("inCost").value = goal.cost;
  document.getElementById("inMonths").value = goal.months;
  document.getElementById("inLump").value = goal.lump;
  document.getElementById("inSip").value = goal.sip;
  document.getElementById("inEmerg").checked = goal.hasEmerg;
  active.allocOverride = null;
  active.sipOverride = null;
  active.targetOverride = null;
  active.projectedOverride = null;
  active.label = "Baseline glidepath";
  renderAll();
}

function getActiveSnapshot() {
  const p = computePlan(goal);
  const activeAlloc = active.allocOverride || p.start;
  const activeTarget = active.targetOverride !== null ? active.targetOverride : p.target;
  const activeSip = active.sipOverride !== null ? active.sipOverride : goal.sip;
  const activeProj = active.projectedOverride !== null
    ? active.projectedOverride
    : projectGlidepath(goal, activeSip, active.allocOverride);
  return { p, activeAlloc, activeTarget, activeSip, activeProj };
}

function renderAll() {
  document.getElementById("sCostV").textContent = fmt(goal.cost);
  document.getElementById("sMoV").textContent = `${goal.months} mo`;
  document.getElementById("sLumpV").textContent = fmt(goal.lump);
  document.getElementById("sSipV").textContent = fmt(goal.sip);
  document.getElementById("sInflV").textContent = `${(goal.infl * 100).toFixed(1)}%`;

  document.getElementById("phoneTitle").textContent = goal.name;
  document.getElementById("phoneSub").textContent = `${goal.months} months · Emergency fund: ${goal.hasEmerg ? "Yes" : "No"}`;
  document.getElementById("roadTotalMo").textContent = goal.months;
  document.getElementById("roadEndLabel").textContent = `M${goal.months}`;

  const { p, activeAlloc, activeTarget, activeProj } = getActiveSnapshot();
  const pct = Math.min(100, Math.round((activeProj / activeTarget) * 100));
  const gap = activeProj - activeTarget;

  document.getElementById("planMoLbl").textContent = goal.months;
  document.getElementById("planProj").textContent = fmt(activeProj);
  document.getElementById("planTarget").textContent = fmt(activeTarget);
  const gapEl = document.getElementById("planGap");
  gapEl.textContent = fmtSigned(gap);
  gapEl.style.color = gap >= 0 ? "var(--green)" : "var(--red)";
  document.getElementById("ringPct").textContent = `${pct}%`;
  document.getElementById("ringArc").setAttribute("stroke-dashoffset", (251.3 * (1 - pct / 100)).toFixed(1));

  document.getElementById("roadProj").textContent = fmt(activeProj);
  document.getElementById("roadTarget").textContent = fmt(activeTarget);
  document.getElementById("roadActiveBadge").textContent = `Active plan: ${active.label}`;

  const debtAlert = document.getElementById("planDebtAlert");
  if (p.projDebt >= activeTarget) {
    debtAlert.className = "alert alert-green";
    debtAlert.textContent = `100% Debt (7%) reaches ${fmt(p.projDebt)} — you can hit your goal with zero equity risk.`;
  } else {
    const extraDebt = Math.max(0, solveSip(goal.lump, activeTarget, R_DEBT, goal.months) - goal.sip);
    debtAlert.className = "alert alert-amber";
    debtAlert.textContent = `At ${fmt(goal.sip)}/mo, 100% Debt (7%) reaches ${fmt(p.projDebt)} (${fmt(activeTarget - p.projDebt)} short). Adding +${fmt(extraDebt)}/mo closes it with zero equity.`;
  }

  document.getElementById("barEq").style.width = `${activeAlloc.eq}%`;
  document.getElementById("barDt").style.width = `${activeAlloc.dt}%`;
  document.getElementById("barLiq").style.width = `${activeAlloc.liq}%`;
  document.getElementById("lblEq").textContent = `${activeAlloc.eq}%`;
  document.getElementById("lblDt").textContent = `${activeAlloc.dt}%`;
  document.getElementById("lblLiq").textContent = `${activeAlloc.liq}%`;

  renderGlideChart(p.sched, active.allocOverride);
  renderCompareTable(p);
  renderScenarioCard(selectedScenario);
  renderGoalPool();
}

function renderGlideChart(sched, allocOverride) {
  const svg = document.getElementById("glideSvg");
  const w = 320;
  const xOf = (m) => (m / goal.months) * w;
  const yOf = (pct) => 10 + (1 - pct / 100) * 78;
  const phases = allocOverride ? [{ from: 0, to: goal.months, ...allocOverride }] : sched;
  let eqPts = `${xOf(0)},${yOf(0)} `;
  let dtPts = `${xOf(0)},${yOf(0)} `;
  for (const ph of phases) {
    eqPts += `${xOf(ph.from)},${yOf(ph.eq)} ${xOf(ph.to)},${yOf(ph.eq)} `;
    dtPts += `${xOf(ph.from)},${yOf(ph.eq + ph.dt)} ${xOf(ph.to)},${yOf(ph.eq + ph.dt)} `;
  }
  eqPts += `${xOf(goal.months)},${yOf(0)}`;
  dtPts += `${xOf(goal.months)},${yOf(0)}`;
  const lockX = xOf(Math.max(0, goal.months - 6));
  svg.innerHTML = `
    <rect x="0" y="10" width="${w}" height="78" fill="#CBD5E1" rx="4" />
    <polygon points="${dtPts}" fill="#00A87E" />
    <polygon points="${eqPts}" fill="#3B82F6" />
    <line x1="${lockX}" y1="8" x2="${lockX}" y2="90" stroke="#171A1F" stroke-width="1.5" stroke-dasharray="3 3" />
    <text x="4" y="106" font-size="9" fill="#475569">M0</text>
    <text x="${Math.max(40, lockX - 28)}" y="106" font-size="9" fill="#475569">Final 6m: 0% Eq</text>
    <text x="${w - 22}" y="106" font-size="9" fill="#475569">M${goal.months}</text>
  `;
}

function renderCompareTable(p) {
  const rows = [
    ["100% Savings", "3.0%", p.projSav, p.projSav - p.target, Math.max(0, p.reqSav - goal.sip)],
    ["100% Debt MF", "7.0%", p.projDebt, p.projDebt - p.target, Math.max(0, p.reqDebt - goal.sip)],
    ["Glidepath (0% final 6m)", "Blended", p.projGlide, p.projGlide - p.target, Math.max(0, p.reqGlide - goal.sip)],
    ["100% Equity (illustrative)", "12.0%*", p.projEq, p.projEq - p.target, 0]
  ];
  document.getElementById("compareBody").innerHTML = rows.map(r => `
    <tr class="${r[0].startsWith("Glidepath") ? "hl" : ""}">
      <td>${r[0]}</td>
      <td>${r[1]}</td>
      <td>${fmt(r[2])}</td>
      <td style="color:${r[3] >= 0 ? "var(--green)" : "var(--red)"}">${fmtSigned(r[3])}</td>
      <td>${r[4] > 0 ? "+" + fmt(r[4]) + "/mo" : "—"}</td>
    </tr>
  `).join("");
}

function renderScenarioCard(key) {
  const s = computeScenario(key, goal);
  const alert = document.getElementById("consentAlert");
  alert.className = `alert ${s.cls}`;
  alert.innerHTML = `<strong>${lang === "hi" ? s.badgeHi : s.badge}</strong><div style="margin-top:3px;">${lang === "hi" ? s.summaryHi : s.summary}</div>`;

  document.getElementById("cOldEq").style.width = `${s.oldAlloc.eq}%`;
  document.getElementById("cOldDt").style.width = `${s.oldAlloc.dt}%`;
  document.getElementById("cOldLiq").style.width = `${s.oldAlloc.liq}%`;
  document.getElementById("cOldEqT").textContent = `${s.oldAlloc.eq}%`;
  document.getElementById("cOldDtT").textContent = `${s.oldAlloc.dt}%`;
  document.getElementById("cOldLiqT").textContent = `${s.oldAlloc.liq}%`;

  document.getElementById("cNewEq").style.width = `${s.newAlloc.eq}%`;
  document.getElementById("cNewDt").style.width = `${s.newAlloc.dt}%`;
  document.getElementById("cNewLiq").style.width = `${s.newAlloc.liq}%`;
  document.getElementById("cNewEqT").textContent = `${s.newAlloc.eq}%`;
  document.getElementById("cNewDtT").textContent = `${s.newAlloc.dt}%`;
  document.getElementById("cNewLiqT").textContent = `${s.newAlloc.liq}%`;

  document.getElementById("toPro").textContent = s.pro;
  document.getElementById("toCon").textContent = s.con;
  document.getElementById("consentImpact").textContent = s.impact;
}

function selectScenario(key, btn) {
  selectedScenario = key;
  document.querySelectorAll(".scen-btn").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  renderScenarioCard(key);
  switchTab("consent");
}

function approveCurrentScenario() {
  const s = computeScenario(selectedScenario, goal);
  const oldSnap = getActiveSnapshot();
  active.allocOverride = s.apply.allocOverride ? { ...s.apply.allocOverride } : null;
  if (s.apply.sipOverride !== null) active.sipOverride = s.apply.sipOverride;
  if (s.apply.targetOverride !== null) active.targetOverride = s.apply.targetOverride;
  active.projectedOverride = s.apply.projectedOverride;
  active.label = s.apply.label;
  active.decisions.push({ scen: selectedScenario, decision: "APPROVED", proj: active.projectedOverride });

  document.getElementById("reroutePath").setAttribute("opacity", "1");
  document.getElementById("rerouteLabel").setAttribute("opacity", "1");

  renderAll();
  addLog(`APPROVED (${s.badge}): projection updated ${fmt(oldSnap.activeProj)} → ${fmt(active.projectedOverride)}; allocation ${s.newAlloc.eq}/${s.newAlloc.dt}/${s.newAlloc.liq}.`, "");
  if (journey.pausedAt !== null) {
    journey.choices[journey.pausedAt] = "APPROVED";
    document.getElementById("btnResumeJourney").disabled = false;
  }
}

function keepCurrentPlan() {
  const s = computeScenario(selectedScenario, goal);
  active.decisions.push({ scen: selectedScenario, decision: "KEPT" });
  addLog(`KEPT PLAN (${s.badge}): allocation and projection left unchanged.`, "keep");
  if (journey.pausedAt !== null) {
    journey.choices[journey.pausedAt] = "KEPT";
    document.getElementById("btnResumeJourney").disabled = false;
  }
}

function updateRoadVisual(m) {
  const x = 50 + (m / goal.months) * 780;
  document.getElementById("roadProgressLine").setAttribute("x2", x);
  document.getElementById("bikeIcon").setAttribute("transform", `translate(${x}, 48)`);
  document.getElementById("curMonth").textContent = m;
}

function startJourney() {
  resetJourney();
  loadAaravBaseline();
  journey.running = true;
  document.getElementById("journeySummary").classList.add("hidden");
  document.getElementById("btnPlayJourney").disabled = true;
  document.getElementById("btnResumeJourney").disabled = true;
  runJourneyTick();
}

function runJourneyTick() {
  clearInterval(journey.timer);
  journey.timer = setInterval(() => {
    if (journey.month >= goal.months) {
      clearInterval(journey.timer);
      journey.running = false;
      document.getElementById("btnPlayJourney").disabled = false;
      document.getElementById("btnResumeJourney").disabled = true;
      showJourneyEnding();
      return;
    }
    journey.month += 1;
    updateRoadVisual(journey.month);

    if (journey.stops.includes(journey.month)) {
      clearInterval(journey.timer);
      journey.pausedAt = journey.month;
      const scenKey = journey.stopMap[journey.month];
      const btn = document.querySelector(`.scen-btn[data-scen="${scenKey}"]`);
      selectScenario(scenKey, btn);
      document.getElementById(`ms${journey.month}`).setAttribute("fill", "#B45309");
      document.getElementById("btnResumeJourney").disabled = false;
      document.getElementById("roadStatus").firstElementChild.innerHTML =
        `<strong>Paused at Month ${journey.month}</strong> — choose <em>Approve change</em> or <em>Keep plan</em> in the Consent screen, then press Continue.`;
    }
  }, 180);
}

function resumeJourney() {
  if (!journey.running) return;
  journey.pausedAt = null;
  document.getElementById("btnResumeJourney").disabled = true;
  runJourneyTick();
}

function resetJourney() {
  clearInterval(journey.timer);
  journey.running = false;
  journey.pausedAt = null;
  journey.month = 0;
  journey.choices = {};
  document.getElementById("btnPlayJourney").disabled = false;
  document.getElementById("btnResumeJourney").disabled = true;
  document.getElementById("reroutePath").setAttribute("opacity", "0");
  document.getElementById("rerouteLabel").setAttribute("opacity", "0");
  document.getElementById("journeySummary").classList.add("hidden");
  [6, 12, 18].forEach(m => {
    const el = document.getElementById(`ms${m}`);
    if (el) el.setAttribute("fill", "#64748B");
  });
  active = { allocOverride: null, sipOverride: null, targetOverride: null, projectedOverride: null, label: "Baseline glidepath", decisions: [] };
  updateRoadVisual(0);
  renderAll();
}

function showJourneyEnding() {
  const base = computePlan(goal);
  const snap = getActiveSnapshot();
  const diff = snap.activeProj - base.projGlide;
  const approvedCount = Object.values(journey.choices).filter(v => v === "APPROVED").length;
  const sum = document.getElementById("journeySummary");
  sum.classList.remove("hidden");
  sum.innerHTML = `<strong>Journey complete (Month ${goal.months})</strong> — You approved <strong>${approvedCount}</strong> of 3 scenario decisions. ` +
    `Your ending projection: <strong>${fmt(snap.activeProj)}</strong> vs doing nothing (baseline glidepath): <strong>${fmt(base.projGlide)}</strong> ` +
    `(${fmtSigned(diff)} difference). Target: <strong>${fmt(snap.activeTarget)}</strong>.`;
}

function toggleVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const hint = document.getElementById("voiceHint");
  if (!SR) {
    hint.textContent = "Voice input is not supported in this browser. Please type your goal above.";
    return;
  }
  const rec = new SR();
  rec.lang = lang === "hi" ? "hi-IN" : "en-IN";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  hint.textContent = `Listening (${rec.lang})...`;
  rec.onresult = (e) => {
    document.getElementById("goalText").value = e.results[0][0].transcript;
    hint.textContent = "Captured voice text. Click Read goal details to confirm.";
    parseFromText();
  };
  rec.onerror = () => {
    hint.textContent = "Microphone unavailable or blocked. Please type your goal above.";
  };
  rec.start();
}

function testSafety(type) {
  const map = {
    fo: "Planned refusal: F&O is unsuitable for a fixed 6–36 month goal. Equity is capped by horizon and set to 0% in the final 6 months.",
    return: "Planned refusal: No market investment assures a fixed 15% return. Only illustrative scenarios are shown.",
    stock: "Planned redirect: GoalPilot guides asset classes only. For specific fund choices, users may opt in to Groww MF Prime."
  };
  document.getElementById("safetyReply").textContent = map[type];
  addLog(`Safety test (${type}): planned refusal rule displayed.`, "warn");
}

function renderGoalPool() {
  const pct = parseFloat(document.getElementById("gpOffer").value);
  const size = parseInt(document.getElementById("gpSize").value, 10);
  document.getElementById("gpOfferVal").textContent = `${pct.toFixed(1)}%`;
  document.getElementById("gpSizeVal").textContent = size;
  const target = getActiveSnapshot().activeTarget;
  const savings = target * (pct / 100);
  const gap = Math.max(0, target - computePlan(goal).projGlide);
  const cov = gap > 0 ? Math.min(100, Math.round((savings / gap) * 100)) : 100;
  document.getElementById("gpResult").innerHTML =
    `An illustrative <strong>${pct.toFixed(1)}%</strong> offer on <strong>${fmt(target)}</strong> equals <strong>${fmt(savings)}</strong> ` +
    (gap > 0 ? `(about <strong>${cov}%</strong> of your ${fmt(gap)} glidepath gap).` : `(extra cushion above your target).`) +
    `<br/><span class="note">Future concept, not in MVP. Total pool signal only: ${size} savers, zero personal data shared.</span>`;
}

function addLog(msg, kind = "") {
  const ts = new Date().toLocaleTimeString();
  const html = `<div class="log-item ${kind}"><strong>[${ts}]</strong> ${msg}</div>`;
  document.getElementById("deskLog").insertAdjacentHTML("afterbegin", html);
  document.getElementById("phoneLog").insertAdjacentHTML("afterbegin", html);
}

function switchTab(tab) {
  document.querySelectorAll(".tab-view").forEach(el => el.classList.add("hidden"));
  document.getElementById(`tab-${tab}`).classList.remove("hidden");
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  const names = { intake: "Intake", plan: "Plan", consent: "Consent", safety: "Safety", pool: "GoalPool" };
  document.getElementById("phoneStepTag").textContent = names[tab];
}

document.querySelectorAll("#langSeg button").forEach(btn => {
  btn.addEventListener("click", () => {
    lang = btn.dataset.lang;
    document.querySelectorAll("#langSeg button").forEach(b => b.classList.toggle("active", b === btn));
    document.querySelectorAll("[data-en]").forEach(el => el.textContent = el.getAttribute(`data-${lang}`));
    renderScenarioCard(selectedScenario);
  });
});

renderAll();
addLog("Prototype loaded with Aarav baseline: ₹1,32,300 target, ₹1,22,552 glidepath at ₹3,000/mo.");
