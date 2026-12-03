// Public protocol only. Validate before serializing on the phone and again at the relay.
export const TILE = /^(?:[mps][1-9]|z[1-7])$/;
export const FLOWER = /^f[1-8]$/;
export const YAKU = /^(?:천화|지화|츠모|멘젠|멘젠츠모|전구인|핑후|퐁퐁후|삼안커|사안커|오안커|역패\([東南西北白發中]\)|소삼원|대삼원|소사희|대사희|일기통관|청일색|혼일색|[안명]깡×[1-5]|영상개화|해저|단기대기|화만관|무자무화|춘하추동|매난국죽|정화\([春夏秋冬梅蘭菊竹]\)|친장가|본장×[1-9])$/u;
const keys = (o, s) => o && typeof o === 'object' && Object.keys(o).sort().join(',') === s;
const int = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
const matches = (v, r) => typeof v === 'string' && r.test(v) && !v.endsWith('\n');
const list = (a, n, pred) => Array.isArray(a) && a.length <= n && a.every(pred);
const tiles = (a, n) => list(a, n, t => matches(t, TILE));
const seat = v => int(v, 0, 3);
const gold = v => int(v, -1e12, 1e12);
function meld(m) {
  if (!keys(m, 'from,kind,tiles')) return false;
  if (m.kind === 'ankan') return m.from === null && Array.isArray(m.tiles) && m.tiles.length === 4 && matches(m.tiles[0], TILE) && m.tiles[1] === null && m.tiles[2] === m.tiles[0] && m.tiles[3] === null;
  const n = ['chi','pon'].includes(m.kind) ? 3 : ['minkan','addkan'].includes(m.kind) ? 4 : 0;
  return n > 0 && seat(m.from) && tiles(m.tiles, n) && m.tiles.length === n;
}
function result(r) {
  if (keys(r,'kind') && r.kind === 'draw') return true;
  return keys(r,'bet,delta,from,kind,tai,winner,yaku') && seat(r.winner) &&
    (r.kind === 'tsumo' ? r.from === null : r.kind === 'ron' && seat(r.from) && r.from !== r.winner) &&
    [100,1000,10000,100000].includes(r.bet) && int(r.tai,0,200) && list(r.delta,4,gold) && r.delta.length === 4 &&
    list(r.yaku, 32, y => Array.isArray(y) && y.length === 2 && matches(y[0],YAKU) && int(y[1],1,200));
}
export function valid(s) {
  return !!(keys(s,'dealer,handNo,honba,lang,remain,result,seats,turn,wind') && seat(s.dealer) && seat(s.wind) &&
    int(s.handNo,1,100000) && int(s.honba,0,9) && int(s.remain,0,144) && ['ko','en','zh-TW'].includes(s.lang) &&
    (s.result === null ? seat(s.turn) : s.turn === null && result(s.result)) && list(s.seats,4,p =>
      keys(p,'discards,flowers,melds,score,wind') && seat(p.wind) && gold(p.score) && tiles(p.discards,144) &&
      list(p.flowers,8,f => matches(f,FLOWER)) && list(p.melds,5,meld)) && s.seats.length === 4);
}
