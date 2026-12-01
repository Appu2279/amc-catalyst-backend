/* AMC Catalyst Clinical Simulator - shared core.
   Builds the patient, examiner and feedback prompts and routes candidate speech.
   Used inline by the Claude page and by server.js on the website version, so both behave the same. */
(function (root) {
  "use strict";

  function fmtUp(s) {
    s = Math.max(0, Math.floor(s || 0));
    return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }

  /* Who is the candidate talking to? Returns "examiner" or "patient". */
  function route(text) {
    var t = " " + String(text || "").toLowerCase().replace(/\s+/g, " ").trim() + " ";
    if (/^\s*(dear |to the |to )?examiner\b/.test(t)) return "examiner";
    if (/\b(is that (ok|okay|alright|all right)|do you mind|are you (ok|okay|happy)|may i examine you|can i examine you|is it (ok|okay) if i)\b/.test(t)) return "patient";
    var phrases = [
      /\b(may|can|could) i (have|get|see|request|know) (the|his|her|their|any|some)\b/,
      /\bi('d| would) like to (see|request|know|have|get) (the|his|her|their|any|some)\b/,
      /\b(vital signs|vitals|observations|obs|ecg|x-?ray|bloods?|blood tests?|results?|urinalysis|dipstick|bsl|blood sugar|ankle brachial|abi|pregnancy test|beta ?hcg|ct scan|ultrasound|mri)\b.*\b(please|show|have|see|available|results?)\b/,
      /\b(on (general )?(inspection|palpation|percussion|auscultation|examination))\b/,
      /\b(i am|i'm|im|i will|i'll|now i|let me|next i|i'm now|i am now|im now|i'm going to|im going to|i am going to)\b.{0,40}\b(inspect|palpat|percuss|auscultat|check|test|feel|look|listen|measur|assess|elicit|observe|perform|examin|tap|compar)/,
      /\b(what do i|what can i|do i) (see|feel|hear|find)\b/,
      /\b(findings?|my (most likely|working|provisional|differential) diagnos[ie]s|my differentials?|in summary|to summari[sz]e|my impression)\b/,
      /\bwhat (is|are) the (findings?|results?|vital|pulse|blood pressure|temperature|saturation)/
    ];
    for (var i = 0; i < phrases.length; i++) if (phrases[i].test(t)) return "examiner";
    return "patient";
  }

  function roomTranscript(log, includeExaminer) {
    return (log || []).filter(function (l) { return includeExaminer || l.who !== "exam"; }).map(function (l) {
      if (l.who === "cand") return "Doctor" + (l.to === "examiner" ? " (to the examiner)" : "") + ": " + l.text;
      if (l.who === "pat") return "Patient: " + l.text;
      if (l.who === "exam") return "Examiner: " + l.text;
      return "[" + l.text + "]";
    }).join("\n");
  }

  function patientPrompt(st, log, text, elapsed) {
    return st.patientPrompt +
      "\n\nLIVE SESSION\nThe consultation is under way. Elapsed time " + fmtUp(elapsed) + " of 8 minutes. Below is what has been said in the room so far, then the doctor's latest words to you." +
      "\nReply with only what you would say aloud as this patient. One to three short sentences. Plain text, no labels, no quotation marks. Use a short action in square brackets only when the doctor physically asks you to do something, for example [swallows] or [walks slowly to the door and back]." +
      "\nLines marked (to the examiner) were said to the examiner, not to you. Stay in character and never reveal anything the doctor has not asked about. Never describe examination findings." +
      "\n\nRoom so far:\n" + (roomTranscript(log, false) || "(nothing yet)") + "\n\nDoctor to you now: " + text;
  }

  function examinerPrompt(st, log, text, elapsed) {
    return st.examinerPrompt +
      "\n\nLIVE SESSION OVERRIDES\nThe platform delivers every timed prompt itself (task prompts, the one-minute warning and Time is up). Never give a timed prompt yourself." +
      "\nElapsed time " + fmtUp(elapsed) + " of 8 minutes. Answer only the candidate's latest words to you, briefly, as you would say aloud. Plain text, no labels." +
      "\nIf the candidate describes performing a specific examination step on the patient, give the finding for that step only. If they ask for a result or finding that is in your information, give only that item. If they only say they would do something, or name a whole system without doing a step, say: Please go ahead, or ask which part they want." +
      "\nIf they present findings, a diagnosis or a plan to you, acknowledge neutrally (for example Thank you, or Please continue) and do not say whether it is correct." +
      "\n\nTranscript so far:\n" + (roomTranscript(log, true) || "(nothing yet)") + "\n\nCandidate to you now: " + text;
  }

  function practiceCriteria(st) {
    var all = (st.checklist || []).map(function (x) { return x.criterion; });
    var core = all.filter(function (n) { return !/^(opening|initial approach|professionalism|preparation|introduction|safety and preparation)/i.test(n); });
    return (core.length >= 7 ? core : all).slice(0, 7);
  }

  function feedbackPrompt(st, log, endAt) {
    var tx = (log || []).map(function (l) {
      var who = l.who === "cand" ? ("Candidate" + (l.to === "examiner" ? " to examiner" : " to patient")) : l.who === "pat" ? "Patient" : l.who === "exam" ? "Examiner" : "System";
      return "[" + fmtUp(l.t) + "] " + who + ": " + l.text;
    }).join("\n");
    return "You are a senior AMC Clinical Examination examiner giving an educational post-station report to an International Medical Graduate on the AMC Catalyst practice platform. Mark ONLY from the transcript evidence below. Do not give credit for anything the candidate did not say or do. Stations are original practice stations, not real AMC stations, and the score is educational and does not predict an official AMC result." +
"\n\nMarking principles (AMC Clinical Examination Specification V8.3 and AMC Tips from Examiners):" +
"\n- Global rating on a 7-point scale decides the station. 4 or more is a pass. Also give the educational judgement Strong, Borderline or Unsatisfactory." +
"\n- Key steps are observed or not observed." +
"\n- Domain scores use 1 to 7 with the station anchors." +
"\n- No marks for tasks not requested. In examination stations the candidate must actually perform and narrate each step, and report findings rather than intentions. Saying I would examine without doing it earns nothing. Give one diagnosis when asked for most likely. Management must be specific (drug, dose, route, timing, who and where), not simply refer on." +
"\n- Reward safe, patient-centred, structured practice: hand hygiene, introduction and identity check, consent, pain check before touching, chaperone for intimate examinations, open then closed questions, ICE, signposting, empathy, plain language, chunk and check, teach-back, specific safety-net, invitation for questions." +
"\n- Judge clinical content against current Australian guidelines (Therapeutic Guidelines, RACGP, Australian Immunisation Handbook, Heart Foundation and CSANZ, RANZCOG, RANZCP, RCH, ACSQHC Clinical Care Standards). Flag non-Australian or outdated advice." +
"\n- Time management: assessment time was 8 minutes. Check whether tasks were covered in proportion and whether the candidate reached the diagnosis and plan." +
"\n\nStation: " + st.id + " " + st.title +
"\nPredominant assessment area: " + st.paa +
"\nCandidate instructions: " + st.vignette.reading_screen_text +
"\nTasks: " + st.vignette.tasks.map(function (t, i) { return (i + 1) + ". " + t; }).join(" ") +
"\nStation-specific emphasis: " + st.feedbackNote +
"\n\nExaminer checklist (JSON): " + JSON.stringify(st.checklist) +
"\nMarking rubric (JSON): " + JSON.stringify(st.rubric) +
"\nTips and traps (JSON): " + JSON.stringify(st.tips) +
"\nIdeal model consultation (JSON): " + JSON.stringify(st.model) +
"\n\nStation ended at " + fmtUp(endAt) + "." +
"\nTRANSCRIPT\n" + tx +
"\n\nWrite in plain Australian English. Do not use markdown symbols such as asterisks, hashes, slashes, angle brackets, semicolons or exclamation marks inside any string. Return ONLY a JSON object with exactly these keys:" +
"\n{\n \"global_rating\": integer 1 to 7,\n \"judgement\": \"Strong\" or \"Borderline\" or \"Unsatisfactory\",\n \"summary\": two or three sentences,\n \"key_steps\": [ { \"step\": key step text from the rubric, \"observed\": true or false, \"evidence\": short quote or reason from the transcript } ] one per rubric key step in order,\n \"domains\": [ { \"domain\": rubric domain name, \"score\": integer 1 to 7, \"comment\": one sentence } ] one per rubric domain in order,\n \"critical_errors\": [ { \"error\": text, \"why\": why it is dangerous } ] empty if none,\n \"strengths\": [ up to 4 short items ],\n \"missed_points\": [ specific clinical points the candidate missed, up to 8 ],\n \"fixes\": [ { \"issue\": what went wrong, \"fix\": how to fix it, \"say\": an example sentence the candidate could say next time } ] up to 5,\n \"time_management\": one or two sentences,\n \"priorities\": [ 3 to 5 priorities for the next practice session ],\n \"approach\": three or four sentences on how to approach this station type even if the topic is unfamiliar,\n \"practice_checklist\": [ { \"criterion\": criterion text exactly as listed, \"met\": true or false, \"evidence\": short quote or reason } ] one per practice criterion in this order: " + JSON.stringify(practiceCriteria(st)) + ". Judge each one using the matching examiner checklist entry.\n}";
  }

  function normaliseFeedback(fb) {
    fb = fb || {};
    var n = function (x) { return Math.max(1, Math.min(7, Math.round(Number(x) || 1))); };
    var arr = function (x) { return Array.isArray(x) ? x : []; };
    var out = {
      global_rating: n(fb.global_rating), judgement: String(fb.judgement || ""), summary: String(fb.summary || ""),
      key_steps: arr(fb.key_steps).map(function (k) { return { step: String(k.step || ""), observed: !!k.observed, evidence: String(k.evidence || "") }; }),
      domains: arr(fb.domains).map(function (d) { return { domain: String(d.domain || ""), score: n(d.score), comment: String(d.comment || "") }; }),
      critical_errors: arr(fb.critical_errors).map(function (c) { return { error: String((c && c.error) || c || ""), why: String((c && c.why) || "") }; }),
      strengths: arr(fb.strengths).map(String), missed_points: arr(fb.missed_points).map(String),
      fixes: arr(fb.fixes).map(function (f) { return { issue: String(f.issue || ""), fix: String(f.fix || ""), say: String(f.say || "") }; }),
      time_management: String(fb.time_management || ""), priorities: arr(fb.priorities).map(String), approach: String(fb.approach || ""),
      practice_checklist: arr(fb.practice_checklist).slice(0, 7).map(function (k) { return { criterion: String(k.criterion || ""), met: !!k.met, evidence: String(k.evidence || "") }; })
    };
    out.practice_score = out.practice_checklist.filter(function (k) { return k.met; }).length;
    out.practice_pass = out.practice_score >= 4;
    return out;
  }

  function parseJsonLoose(text) {
    var s = String(text || "");
    var a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) throw new Error("no JSON object in reply");
    return JSON.parse(s.slice(a, b + 1));
  }

  function cleanReply(t) {
    return String(t || "").trim().replace(/^\s*(patient|examiner)\s*:\s*/i, "").replace(/^["“]+|["”]+$/g, "").trim();
  }

  var api = { fmtUp: fmtUp, route: route, roomTranscript: roomTranscript, patientPrompt: patientPrompt, examinerPrompt: examinerPrompt,
    feedbackPrompt: feedbackPrompt, practiceCriteria: practiceCriteria, normaliseFeedback: normaliseFeedback, parseJsonLoose: parseJsonLoose, cleanReply: cleanReply };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.SimCore = api;
})(typeof window !== "undefined" ? window : globalThis);
