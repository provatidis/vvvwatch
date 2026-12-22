import { CHAIN, DEAD, VENICE, VVV, ZERO } from './config.js';

const providers = ['https://base-rpc.publicnode.com', 'https://base.rpc.blxrbdn.com'];
// Base usually finalizes a block within about 20 minutes. A much older head can hide a recent burn.
const MAX_FINALIZED_AGE = 60 * 60_000;
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word = address => '0x' + address.toLowerCase().slice(2).padStart(64, '0');
const safe = word(VENICE.buybackSafe);
const sinks = [word(ZERO), word(DEAD)];
const token = VVV.token.toLowerCase();
const hex = number => '0x' + number.toString(16);
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);

function quantity(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) throw Error('Invalid RPC quantity');
  const parsed = Number(BigInt(value));
  if (!Number.isSafeInteger(parsed)) throw Error('RPC quantity exceeds the safe integer range');
  return parsed;
}

function header(block) {
  if (!hash(block?.hash)) throw Error('Missing Base block hash');
  return {height:quantity(block.number), timestamp:quantity(block.timestamp), hash:block.hash.toLowerCase()};
}

function isBurn(log) {
  const topics = log?.topics;
  return log?.address?.toLowerCase() === token && Array.isArray(topics) && topics.length === 3 &&
    topics[0]?.toLowerCase() === transfer && topics[1]?.toLowerCase() === safe && sinks.includes(topics[2]?.toLowerCase());
}

function decode(log, from, to) {
  if (!isBurn(log) || log.removed || !hash(log.transactionHash) || !hash(log.blockHash) || !hash(log.data))
    throw Error('Invalid Safe burn log');
  const block = quantity(log.blockNumber);
  if (block < from || block > to) throw Error('Safe burn outside requested range');
  return {tx:log.transactionHash.toLowerCase(), block, blockHash:log.blockHash.toLowerCase(),
    index:quantity(log.logIndex), amount:BigInt(log.data), sink:log.topics[2].toLowerCase()};
}

async function confirm(rpc, logs, getBlock) {
  const first = logs[0];
  const [receipt, block] = await Promise.all([rpc('eth_getTransactionReceipt', [first.tx]), getBlock(first.block)]);
  if (quantity(receipt.status) !== 1 || receipt.transactionHash?.toLowerCase() !== first.tx ||
      quantity(receipt.blockNumber) !== first.block || receipt.blockHash?.toLowerCase() !== block.hash ||
      block.height !== first.block || !Array.isArray(receipt.logs)) throw Error('Unconfirmed Base burn receipt');
  const verified = receipt.logs.filter(isBurn).map(log => decode(log, first.block, first.block));
  const byIndex = new Map(verified.map(log => [log.index, log]));
  if (byIndex.size !== verified.length || byIndex.size !== logs.length || new Set(logs.map(log => log.index)).size !== logs.length)
    throw Error('Duplicate or missing Safe burn logs');
  for (const log of logs) {
    const match = byIndex.get(log.index);
    if (!match || log.block !== first.block || log.blockHash !== block.hash || match.blockHash !== block.hash ||
        match.tx !== first.tx || match.amount !== log.amount || match.sink !== log.sink) throw Error('Safe burn logs disagree with receipt');
  }
  return {tx:first.tx, block:first.block, timestamp:block.timestamp, amount:String(verified.reduce((total, log) => total + log.amount, 0n))};
}

async function scan(afterBlock, rpc) {
  const [chain, finalized] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false])]);
  if (quantity(chain) !== CHAIN.id) throw Error('Expected Base mainnet');
  const tip = header(finalized);
  if (tip.height < afterBlock) throw Error('Finalized Base provider is behind the snapshot');
  // Bound requests even if the snapshot's date and block disagree.
  if (tip.height - afterBlock > 30 * CHAIN.maxLogRange) throw Error('Intraday catch-up range is too large');
  const blocks = new Map([[tip.height, Promise.resolve(tip)]]);
  function getBlock(height) {
    if (!blocks.has(height)) blocks.set(height, rpc('eth_getBlockByNumber', [hex(height), false]).then(header));
    return blocks.get(height);
  }
  const byTx = new Map();
  // Both endpoints support 50,000 blocks per filter. Limit catch-up to three requests at a time.
  const width = CHAIN.maxLogRange;
  for (let start=afterBlock+1; start<=tip.height; start+=3*width) {
    const ranges = [];
    for (let from=start; from<=Math.min(start+2*width, tip.height); from+=width) {
      const to = Math.min(from+width-1, tip.height);
      const filter = {address:VVV.token, topics:[transfer, safe, sinks], fromBlock:hex(from), toBlock:hex(to)};
      ranges.push(rpc('eth_getLogs', [filter]).then(rows => {
        if (!Array.isArray(rows)) throw Error('Invalid Safe burn log response');
        return rows.map(row => decode(row, from, to));
      }));
    }
    for (const log of (await Promise.all(ranges)).flat()) {
      if (!byTx.has(log.tx)) byTx.set(log.tx, []);
      byTx.get(log.tx).push(log);
    }
  }
  const events = [];
  for (const logs of byTx.values()) {
    const event = await confirm(rpc, logs, getBlock);
    if (event.amount !== '0') events.push(event);
  }
  events.sort((a,b) => a.block-b.block || a.tx.localeCompare(b.tx));
  return {finalizedAt:tip.timestamp * 1000, result:{throughBlock:tip.height, events}};
}

// An attempt uses one provider's finalized chain throughout. A failed scan never advances the caller's cursor.
// A scan that ends at an old block is kept while the next provider is tried.
export async function readFinalizedBurns({afterBlock, fetcher = fetch, now = Date.now}) {
  if (!Number.isSafeInteger(afterBlock) || afterBlock <= 0) throw Error('Invalid starting Base block');
  let failure, older;
  for (const url of providers) {
    async function rpc(method, params) {
      const response = await fetcher(url, {method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0', id:1, method, params}), signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw Error('Base RPC returned HTTP ' + response.status);
      const reply = await response.json();
      if (reply.id !== 1 || reply.error || reply.result == null) throw Error('Missing Base RPC result for ' + method);
      return reply.result;
    }
    try {
      const {finalizedAt, result} = await scan(afterBlock, rpc);
      if (now() - finalizedAt <= MAX_FINALIZED_AGE) return result;
      if (!older || result.throughBlock > older.throughBlock) older = result;
    } catch (error) { failure = error; }
  }
  // Old finalized evidence is still valid, and the next check resumes from its last block.
  if (older) return older;
  throw failure;
}
