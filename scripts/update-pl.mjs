// Fetches the live Premier League table and results from football-data.org,
// writes pl.json (shown on the "PL Table" tab) and fills in any blank actual
// scores in data.json for matches that have finished.
//
// Runs on a schedule via .github/workflows/pl-data.yml. Needs the repo secret
// FOOTBALL_DATA_KEY (free key from https://www.football-data.org/client/register).
// Local test: FOOTBALL_DATA_KEY=xxx node scripts/update-pl.mjs
// Offline test: PL_MOCK=path/to/mock.json node scripts/update-pl.mjs

import fs from "node:fs";

const KEY = process.env.FOOTBALL_DATA_KEY;
const API = "https://api.football-data.org/v4/competitions/PL";

async function get(path){
  const res = await fetch(API + path, { headers: { "X-Auth-Token": KEY } });
  if(!res.ok) throw new Error(`football-data.org ${path} → ${res.status} ${await res.text()}`);
  return res.json();
}

// --- team-name matching (the site uses short names like "Villa", "United") ---
const TEAM_ALIASES = {
  manutd:"united", manunited:"united", manchesterunited:"united", mufc:"united", manu:"united", united:"united",
  mancity:"city", manchestercity:"city", city:"city",
  tottenham:"spurs", tottenhamhotspur:"spurs", spurs:"spurs",
  astonvilla:"villa", villa:"villa",
  crystalpalace:"palace", palace:"palace",
  nottinghamforest:"forest", nottmforest:"forest", nottsforest:"forest", forest:"forest",
  newcastle:"newcastle", newcastleunited:"newcastle", necastle:"newcastle",
  wolverhampton:"wolves", wolverhamptonwanderers:"wolves", wolves:"wolves",
  brightonandhovealbion:"brighton", brightonhovealbion:"brighton", brighton:"brighton",
  westham:"westham", westhamunited:"westham",
  sheffieldunited:"sheffieldunited", sheffutd:"sheffieldunited",
  leedsunited:"leeds", afcbournemouth:"bournemouth", bournemouth:"bournemouth"
};
function teamKey(s){
  const words = (s||"").toLowerCase().replace(/&/g," and ").replace(/[^a-z ]/g," ").split(/\s+/)
    .filter(w => w && !["fc","afc","the"].includes(w));
  if(!words.length) return "";
  const joined = words.join("");
  if(TEAM_ALIASES[joined]) return TEAM_ALIASES[joined];
  while(words.length>1 && ["city","united","utd","town","rovers","albion","athletic","wanderers","hotspur"].includes(words[words.length-1])) words.pop();
  const j2 = words.join("");
  return TEAM_ALIASES[j2] || j2;
}
// Nicer display names than football-data's short names
const DISPLAY = { "Brighton Hove":"Brighton", "Nottingham":"Nott'm Forest", "Wolverhampton":"Wolves", "Ipswich Town":"Ipswich", "Leeds United":"Leeds" };
const showName = t => { const n = t.shortName || t.name; return DISPLAY[n] || n; };
const keysFor = team => new Set([team.name, team.shortName, team.tla].filter(Boolean).map(teamKey));
const blank = v => v===undefined || v===null || v==="";

async function main(){
  let standings, matches;
  if(process.env.PL_MOCK){
    ({standings, matches} = JSON.parse(fs.readFileSync(process.env.PL_MOCK, "utf8")));
  } else {
    if(!KEY) throw new Error("FOOTBALL_DATA_KEY secret is not set");
    standings = await get("/standings");
    matches = await get("/matches");
  }

  // ---- pl.json: league table + any live games ----
  const total = (standings.standings||[]).find(s=>s.type==="TOTAL") || standings.standings[0];
  const pl = {
    updated: new Date().toISOString(),
    season: standings.season ? `${standings.season.startDate.slice(0,4)}/${standings.season.endDate.slice(2,4)}` : "",
    matchday: standings.season?.currentMatchday ?? null,
    table: total.table.map(r=>({
      pos: r.position, team: showName(r.team), crest: r.team.crest || "",
      p: r.playedGames, w: r.won, d: r.draw, l: r.lost, gf: r.goalsFor, ga: r.goalsAgainst,
      gd: r.goalDifference, pts: r.points, form: r.form || ""
    })),
    live: (matches.matches||[]).filter(m=>["IN_PLAY","PAUSED"].includes(m.status)).map(m=>({
      home: showName(m.homeTeam), away: showName(m.awayTeam),
      hs: m.score.fullTime.home, as: m.score.fullTime.away, status: m.status
    })),
    // Confirmed kick-off times, for the deadline in the WhatsApp reminder.
    // SCHEDULED = time not confirmed yet; POSTPONED etc. have no real time.
    kickoffs: Object.fromEntries((matches.matches||[])
      .filter(m=>m.utcDate && !["SCHEDULED","POSTPONED","SUSPENDED","CANCELLED"].includes(m.status))
      .map(m=>[`${teamKey(m.homeTeam.name)}|${teamKey(m.awayTeam.name)}`, m.utcDate]))
  };
  const oldPl = fs.existsSync("pl.json") ? JSON.parse(fs.readFileSync("pl.json","utf8")) : null;
  const plChanged = !oldPl || JSON.stringify({...oldPl, updated:0}) !== JSON.stringify({...pl, updated:0});
  if(plChanged) fs.writeFileSync("pl.json", JSON.stringify(pl, null, 2));

  // ---- data.json: fill blank actual scores for finished games ----
  // Only exact home/away matches (so the reverse fixture later in the season
  // never gets mixed up), and never overwrites a score already entered.
  const finished = (matches.matches||[]).filter(m=>m.status==="FINISHED" && m.score?.fullTime?.home!=null);
  const raw = fs.readFileSync("data.json","utf8");
  const data = JSON.parse(raw);
  const filled = [];
  for(const [gwNum, gw] of Object.entries(data.gameweeks||{})){
    for(const fx of gw.fixtures||[]){
      if(!blank(fx.actualHome) || !blank(fx.actualAway)) continue;
      const h = teamKey(fx.home), a = teamKey(fx.away);
      const hit = finished.filter(m=>keysFor(m.homeTeam).has(h) && keysFor(m.awayTeam).has(a));
      if(hit.length!==1) continue;
      fx.actualHome = String(hit[0].score.fullTime.home);
      fx.actualAway = String(hit[0].score.fullTime.away);
      filled.push(`GW${gwNum} ${fx.home} ${fx.actualHome}-${fx.actualAway} ${fx.away}`);
    }
  }
  if(filled.length) fs.writeFileSync("data.json", JSON.stringify(data, null, 2));

  console.log(plChanged ? "pl.json updated" : "pl.json unchanged");
  console.log(filled.length ? "Filled results:\n  " + filled.join("\n  ") : "No new results to fill");
}

main().catch(e=>{ console.error(e.message); process.exit(1); });
