// Glicko-2 rating system (Glickman, http://www.glicko.net/glicko/glicko2.pdf),
// with one rating period per event. Uncertainty (RD) also grows for every
// week a player sits out.

export const DEFAULTS = {
  rating: 1500,      // starting rating
  rd: 350,           // starting rating deviation (uncertainty)
  vol: 0.06,         // starting volatility
  tau: 0.5,          // how fast volatility can change
  maxRd: 350,        // uncertainty never grows past this
  minRd: 45,         // ...or shrinks below this, so active players still move
  periodDays: 7,     // one "rating period" of inactivity = one week
};

const SCALE = 173.7178;
const g = phi => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
const E = (mu, muJ, phiJ) => 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));

export function newPlayer(opts = DEFAULTS) {
  return { rating: opts.rating, rd: opts.rd, vol: opts.vol, lastPlayed: null };
}

// Grow a player's uncertainty for the weeks they sat out since they last
// played. The week they play in is handled by the update itself, so a player
// who comes every week gets no extra aging here.
export function ageRd(p, when, opts = DEFAULTS) {
  if (!p.lastPlayed) return p.rd;
  const periods = Math.max(0, Math.round((when - p.lastPlayed) / 864e5 / opts.periodDays) - 1);
  if (periods === 0) return p.rd;
  const phi = p.rd / SCALE;
  const phiStar = Math.sqrt(phi * phi + p.vol * p.vol * periods);
  return Math.min(opts.maxRd, phiStar * SCALE);
}

// One player's new {rating, rd, vol} after one rating period (one event).
// games: [{opp: {rating, rd}, score: 1|0}], opponents' values as of the start
// of the event. Also returns each game's share of the rating change, which
// add up exactly to the total (Glicko-2 step 7 is a sum over games).
export function updatePeriod(me, games, opts = DEFAULTS) {
  const mu = (me.rating - 1500) / SCALE, phi = me.rd / SCALE;
  const terms = games.map(({ opp, score }) => {
    const muJ = (opp.rating - 1500) / SCALE, gJ = g(opp.rd / SCALE), e = E(mu, muJ, opp.rd / SCALE);
    return { gJ, e, score };
  });
  const v = 1 / terms.reduce((acc, t) => acc + t.gJ * t.gJ * t.e * (1 - t.e), 0);
  const sum = terms.reduce((acc, t) => acc + t.gJ * (t.score - t.e), 0);
  const delta = v * sum;

  // New volatility (Illinois algorithm, section 5.1 step 5)
  const a = Math.log(me.vol * me.vol), tau = opts.tau, eps = 1e-6;
  const f = x => {
    const ex = Math.exp(x), d = phi * phi + v + ex;
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * d * d) - (x - a) / (tau * tau);
  };
  let A = a, B;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else { let k = 1; while (f(a - k * tau) < 0) k++; B = a - k * tau; }
  let fA = f(A), fB = f(B);
  while (Math.abs(B - A) > eps) {
    const C = A + ((A - B) * fA) / (fB - fA), fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;
    B = C; fB = fC;
  }
  const vol = Math.exp(A / 2);

  const phiStar = Math.sqrt(phi * phi + vol * vol);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const perGame = terms.map(t => phiNew * phiNew * t.gJ * (t.score - t.e) * SCALE);
  const rd = Math.min(opts.maxRd, Math.max(opts.minRd, phiNew * SCALE));
  return { rating: me.rating + perGame.reduce((x, y) => x + y, 0), rd, vol, perGame };
}

// Chance that a beats b, counting both players' uncertainty (Glicko's
// "expected score" with the two RDs combined).
export function winProbability(a, b) {
  const phi = Math.sqrt(a.rd * a.rd + b.rd * b.rd) / SCALE;
  return 1 / (1 + Math.exp(-g(phi) * (a.rating - b.rating) / SCALE));
}
