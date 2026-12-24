// A journal of observations, isolated from workstation accounts and order code.
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {existsSync, lstatSync, openSync, closeSync} from 'node:fs';
import {fetchKrakenPublicOHLC} from './providers/kraken-public-ohlc.mjs';
import {BREAKOUT_STRATEGY_ID, classifyDailyBreakoutAt} from './daily-breakout-research.mjs';
import {modeledReturns} from './research-return-contract.mjs';

const DAY = 86400000;
const PAIRS = ['BTC/USD', 'ETH/USD'];
const COSTS = Object.freeze({feeBps:10, slippageBps:10});
const SCHEMA = 'p9-crypto-paper-v1';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const iso = ms => new Date(ms).toISOString();
const latestDay = ms => Math.floor(ms / DAY) * DAY - DAY;
const positive = x => Number.isFinite(x) && x > 0;
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function emptyBook() {
  return {pending:null, completed:[], interrupted:0};
}

// An entry reference becomes observable only after that next bar is complete.
// No bars from before enrollment are counted as paper observations.
function apply(book, day, sample) {
  const age = book.pending ? (day - book.pending.day) / DAY : 0;
  requireThat(typeof sample.setup === 'boolean' &&
    (age === 1 ? positive(sample.entry) : sample.entry === null) &&
    (age === 5 ? positive(sample.exit) : sample.exit === null), 'Invalid paper window');
  if (age === 1) book.pending.entry = sample.entry;
  if (age === 5) {
    const {entry,day:start} = book.pending;
    const {cashOutlayReturnPct} = modeledReturns(entry, sample.exit, COSTS);
    book.completed.push({setupDay:iso(start), entryDay:iso(start + DAY), entry,
      exitDay:iso(day), exit:sample.exit, cashOutlayReturnPct});
    book.pending = null;
  }
  if (!book.pending && sample.setup) book.pending = {day, entry:null};
}

function replay(rows) {
  const books = PAIRS.map(emptyBook);
  let prior = null, chain = SCHEMA, missedDays = 0;
  for (const {day, record, digest} of rows) {
    const row = JSON.parse(record);
    requireThat(Number.isSafeInteger(day) && day >= 0 && day % DAY === 0 &&
      (prior === null || day > prior.day) && row.day === day && row.schema === SCHEMA &&
      /^[a-f0-9]{40}$/.test(row.commit) && row.samples.length === PAIRS.length &&
      hash([chain,day,record]) === digest, 'Journal integrity check failed');
    if (prior && day - prior.day > DAY) {
      missedDays += (day - prior.day) / DAY - 1;
      for (const book of books) {
        if (book.pending) book.interrupted++;
        book.pending = null;
      }
    }
    row.samples.forEach((sample,i) => {
      requireThat(sample.pair === PAIRS[i] && /^[a-f0-9]{64}$/.test(sample.input) &&
        latestDay(Date.parse(sample.observedAt)) === day, 'Invalid paper provenance');
      apply(books[i],day,sample);
    });
    chain = digest;
    prior = row;
  }
  return {prior, chain, books, missedDays};
}

function sampleFor(observation, i, day, state) {
  const {prior,books} = state;
  const bars = observation.completedCandles;
  const last = bars.at(-1);
  requireThat(observation.pair === PAIRS[i] && observation.intervalMinutes === 1440 &&
    observation.status === 'STRUCTURALLY_PLAUSIBLE_NOT_AUTHENTICATED' &&
    observation.missingIntervals === 0 && observation.incompleteCandlesExcluded === 1 &&
    latestDay(Date.parse(observation.retrievedAt)) === day &&
    observation.excludedUnfinishedStartUtc === iso(day + DAY) &&
    last.startUtc === iso(day) && bars.length >= 60 &&
    bars.slice(-50).every(bar => bar.trades > 0 && bar.volumeBaseUnits > 0),
    'Require fresh, aligned, traded daily bars for both pairs');
  // Compare exactly the 50 bars used by the prior decision when still available.
  if (prior) {
    const end = bars.length - (day - prior.day) / DAY;
    if (end >= 50) requireThat(hash(bars.slice(end - 50,end)) === prior.samples[i].input,
      'Previously observed data changed. Preserve the journal for review');
  }
  const pending = books[i].pending;
  const age = pending && day - prior.day === DAY ? (day - pending.day) / DAY : 0;
  return {pair:PAIRS[i], observedAt:observation.retrievedAt, input:hash(bars.slice(-50)),
    setup:classifyDailyBreakoutAt(bars,bars.length - 1).signal === 'HISTORICAL_BREAKOUT',
    entry:age === 1 ? last.open : null, exit:age === 5 ? last.close : null};
}

function summary(rows,state,action,now) {
  const {prior,books,missedDays} = state;
  return {mode:'PAPER_OBSERVATION_ONLY', strategy:BREAKOUT_STRATEGY_ID,
    source:'Kraken public spot OHLC, 1440 min UTC', independentlyVerified:false,
    realOrdersCreated:0, brokerConnected:false, productionGate:'NO_GO', action,
    daysRecorded:rows.length, missedDays, latestCompletedDay:iso(prior.day),
    current:prior.day === latestDay(now), commit:prior.commit, costsEachSide:COSTS,
    pairs:books.map(({pending,completed,interrupted},i) => ({
      pair:PAIRS[i], observedAt:prior.samples[i].observedAt, interrupted,
      pendingSince:pending ? iso(pending.day) : null, closedWindows:completed.length,
      latestOutcome:completed.at(-1) ?? null
    }))};
}

// The CLI supplies the fixed database path and revision. Tests inject a clock and
// mock public transport only. Both markets commit in one SQLite transaction.
export async function observePaper({file,commit,mode,now=()=>new Date(),fetchImpl=globalThis.fetch}) {
  requireThat(['init','tick','status'].includes(mode), 'Unknown paper operation');
  const present = existsSync(file);
  if (present) {
    const info = lstatSync(file);
    requireThat(info.isFile() && info.nlink === 1 && info.size > 0 &&
      info.uid === process.getuid() && (info.mode & 0o077) === 0, 'Unsafe or empty journal');
  } else requireThat(mode === 'init', 'Missing journal. Check the state directory before initializing');
  const readOnly = mode === 'status';
  const startDay = latestDay(now().getTime());
  let observations;
  if (!readOnly) {
    requireThat(/^[a-f0-9]{40}$/.test(commit), 'Require a pinned revision');
    observations = [];
    for (const pair of PAIRS) {
      observations.push(await fetchKrakenPublicOHLC({pair,intervalMinutes:1440,now,fetchImpl}));
    }
    requireThat(latestDay(now().getTime()) === startDay, 'UTC rollover during fetch. Retry');
    if (!present) {
      const empty = replay([]);
      observations.forEach((o,i) => sampleFor(o,i,startDay,empty));
      closeSync(openSync(file,'wx',0o600));
    }
  }
  const db = new DatabaseSync(file,{readOnly});
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 2000;');
    if (!readOnly) db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
    if (!present) db.exec('CREATE TABLE IF NOT EXISTS days (day INTEGER PRIMARY KEY, record TEXT NOT NULL, digest TEXT NOT NULL) STRICT');
    const rows = db.prepare('SELECT day, record, digest FROM days ORDER BY day').all();
    requireThat(!present || rows.length, 'Empty journal. Preserve for review');
    const state = replay(rows);
    if (readOnly) return summary(rows,state,'STATUS',now().getTime());
    requireThat(!state.prior || state.prior.day <= startDay, 'Clock moved backwards');
    const samples = observations.map((o,i) => sampleFor(o,i,startDay,state));
    if (state.prior?.day === startDay) {
      db.exec('COMMIT');
      return summary(rows,state,'ALREADY_RECORDED',now().getTime());
    }
    const record = JSON.stringify({schema:SCHEMA,day:startDay,commit,samples});
    const digest = hash([state.chain,startDay,record]);
    rows.push({day:startDay,record,digest});
    const next = replay(rows);
    db.prepare('INSERT INTO days VALUES (?, ?, ?)').run(startDay,record,digest);
    db.exec('COMMIT');
    return summary(rows,next,'RECORDED',now().getTime());
  } finally {
    db.close(); // also rolls back an unfinished transaction
  }
}
