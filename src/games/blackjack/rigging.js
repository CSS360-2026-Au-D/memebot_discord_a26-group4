import { Deck } from '../cards/Deck.js';

const uniformHands = (playerCount, hand) =>
  Array.from({ length: playerCount }, () => [...hand]);

const perPlayerDraws = (playerCount, cardsPerPlayer) =>
  Array.from({ length: playerCount }, () => cardsPerPlayer).flat();

/**
 * Pads remaining cards behind scripted draws so shoe.size stays >= 25% of capacity
 * and endGame doesn't trigger an unintended "Shoe reshuffled." event.
 * @param {number} playerCount
 * @param {string[]} [scenarioDraws=[]]
 * @returns {string[]}
 */
function withBuffer(playerCount, scenarioDraws = []) {
  const usedCount = (playerCount + 1) * 2 + scenarioDraws.length;
  const bufferCount = Math.ceil((usedCount + 1) / 3);
  return [...scenarioDraws, ...Array(bufferCount).fill('2S')];
}

export const RIG_SCENARIOS = {
  'dealer-natural-21': {
    description: 'Dealer natural 21 (A♥, K♣) vs Player 18 — instant loss.',
    buildDeal: (playerCount) => ({
      playerHands: uniformHands(playerCount, ['10S', '8D']),
      dealerHand: ['AH', 'KC'],
      extraDraws: withBuffer(playerCount),
    }),
  },
  'player-natural-21': {
    description: 'Player 1 natural 21 (A♠, K♥) vs Dealer 16 — 2.5x win.',
    buildDeal: (playerCount) => ({
      playerHands: Array.from({ length: playerCount }, (_, idx) =>
        idx === 0 ? ['AS', 'KH'] : ['10C', '8D']
      ),
      dealerHand: ['9C', '7D'],
      extraDraws: withBuffer(playerCount, ['KD']),
    }),
  },
  'natural-21-push': {
    description: 'Player 1 & Dealer natural 21 — push on natural 21.',
    buildDeal: (playerCount) => ({
      playerHands: Array.from({ length: playerCount }, (_, idx) =>
        idx === 0 ? ['AS', 'KS'] : ['10C', '7D']
      ),
      dealerHand: ['AH', 'QH'],
      extraDraws: withBuffer(playerCount),
    }),
  },
  'player-bust': {
    description: 'Player 16 vs Dealer 18, next K♣ — "hit" to bust.',
    buildDeal: (playerCount) => ({
      playerHands: uniformHands(playerCount, ['10S', '6D']),
      dealerHand: ['10H', '8C'],
      extraDraws: withBuffer(playerCount, perPlayerDraws(playerCount, ['KC'])),
    }),
  },
  'dealer-bust': {
    description: 'Player 18 vs Dealer 16, next K♦ — "stand", dealer busts.',
    buildDeal: (playerCount) => ({
      playerHands: uniformHands(playerCount, ['10S', '8D']),
      dealerHand: ['10H', '6C'],
      extraDraws: withBuffer(playerCount, ['KD']),
    }),
  },
  'dealer-draws-on-16': {
    description: 'Player 18 vs Dealer 16, next 4♠ — "stand", dealer draws to 20.',
    buildDeal: (playerCount) => ({
      playerHands: uniformHands(playerCount, ['10S', '8D']),
      dealerHand: ['10H', '6C'],
      extraDraws: withBuffer(playerCount, ['4S']),
    }),
  },
  split: {
    description: 'Pair 8♠, 8♥ vs Dealer 17 — "split", then "stand" both (18s).',
    buildDeal: (playerCount) => ({
      playerHands: uniformHands(playerCount, ['8S', '8H']),
      dealerHand: ['10H', '7C'],
      extraDraws: withBuffer(playerCount, perPlayerDraws(playerCount, ['QD', 'JC'])),
    }),
  },
};

export const SCENARIO_ALIASES = {
  'dealer-blackjack': 'dealer-natural-21',
  'dealer-21': 'dealer-natural-21',
  'player-blackjack': 'player-natural-21',
  'player-21': 'player-natural-21',
  'natural-21': 'player-natural-21',
  'dealer-and-player-21-push': 'natural-21-push',
  'dealer-player-21-push': 'natural-21-push',
  'both-natural-21': 'natural-21-push',
  'both-blackjack': 'natural-21-push',
  'both-21': 'natural-21-push',
  '21-push': 'natural-21-push',
  'player-draws-and-bust': 'player-bust',
  'player-draw-and-bust': 'player-bust',
  'player-draws-bust': 'player-bust',
  bust: 'player-bust',
  'dealer-draws-and-bust': 'dealer-bust',
  'dealer-draw-and-bust': 'dealer-bust',
  'dealer-draws-bust': 'dealer-bust',
  'dealer-draw-on-16': 'dealer-draws-on-16',
  'dealer-draw-16': 'dealer-draws-on-16',
  'dealer-16': 'dealer-draws-on-16',
  'dealer-draw': 'dealer-draws-on-16',
};

/**
 * Strips optional outer parentheses and normalizes a scenario name to lowercase hyphenated form.
 * @param {string} input
 * @returns {string}
 */
export function normalizeScenarioName(input) {
  let text = String(input ?? '').trim();
  const parenMatch = text.match(/^\((.*)\)$/);
  if (parenMatch) {
    text = parenMatch[1].trim();
  }
  return text
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-');
}

/**
 * Resolves a scenario name or alias to its canonical key in RIG_SCENARIOS, or null if unknown.
 * @param {string} input
 * @returns {string | null}
 */
export function resolveScenario(input) {
  const normalized = normalizeScenarioName(input);
  if (!normalized) return null;
  if (Object.hasOwn(RIG_SCENARIOS, normalized)) return normalized;
  return SCENARIO_ALIASES[normalized] ?? null;
}

/**
 * Lists all canonical blackjack rig scenarios with their descriptions.
 * @returns {Array<{ name: string, description: string }>}
 */
export function listRigScenarios() {
  return Object.entries(RIG_SCENARIOS).map(([name, entry]) => ({
    name,
    description: entry.description,
  }));
}

/**
 * Builds the sequential card draw order matching dealInitialCards Pass 1, Pass 2, and follow-up draws.
 * @param {{ playerHands: Array<Array<import('../cards/Card.js').Card | string>>, dealerHand: Array<import('../cards/Card.js').Card | string>, extraDraws?: Array<import('../cards/Card.js').Card | string> }} spec
 * @returns {Array<import('../cards/Card.js').Card | string>}
 */
export function buildRiggedDrawOrder({ playerHands, dealerHand, extraDraws = [] }) {
  if (!Array.isArray(playerHands) || playerHands.length === 0) {
    throw new Error('playerHands must contain at least one 2-card hand.');
  }
  for (const hand of playerHands) {
    if (!Array.isArray(hand) || hand.length !== 2) {
      throw new Error('Each player hand must contain exactly 2 cards.');
    }
  }
  if (!Array.isArray(dealerHand) || dealerHand.length !== 2) {
    throw new Error('dealerHand must contain exactly 2 cards.');
  }

  return [
    ...playerHands.map((hand) => hand[0]),
    dealerHand[0],
    ...playerHands.map((hand) => hand[1]),
    dealerHand[1],
    ...extraDraws,
  ];
}

/**
 * Creates a Deck whose sequential draw(1) calls return cards in the exact drawOrder provided.
 * @param {Array<import('../cards/Card.js').Card | string>} drawOrderCards
 * @returns {Deck}
 */
export function createRiggedDeck(drawOrderCards) {
  if (!Array.isArray(drawOrderCards) || drawOrderCards.length === 0) {
    throw new Error('drawOrderCards must be a non-empty array of cards.');
  }
  // Deck.draw() pops from the end of its internal array, so reverse drawOrderCards.
  return new Deck([...drawOrderCards].reverse(), { allowDuplicates: true });
}

/**
 * Builds a rigged Deck for a named scenario and player count.
 * @param {string} scenarioInput
 * @param {number} [playerCount=1]
 * @returns {{ scenario: string, description: string, deck: Deck }}
 */
export function createScenarioDeck(scenarioInput, playerCount = 1) {
  if (!Number.isInteger(playerCount) || playerCount < 1) {
    throw new Error('playerCount must be a positive integer.');
  }
  const scenario = resolveScenario(scenarioInput);
  if (!scenario) {
    throw new Error(`Unknown blackjack rig scenario: "${scenarioInput}".`);
  }
  const entry = RIG_SCENARIOS[scenario];
  const drawOrder = buildRiggedDrawOrder(entry.buildDeal(playerCount));
  return {
    scenario,
    description: entry.description,
    deck: createRiggedDeck(drawOrder),
  };
}

/**
 * Builds a concise Discord-ready help summary of the blackjack rig scenarios.
 * @returns {string}
 */
export function formatRigHelp() {
  const lines = listRigScenarios().map(({ name, description }) => `• \`${name}\` — ${description}`);
  return [
    '**Blackjack Rig Commands** (run before clicking **Start Blackjack** in Badger Den):',
    '• `rig blackjack <scenario>` — arm a test scenario',
    '• `rig blackjack status` / `clear` — check or clear the armed rig',
    '',
    '**Available Scenarios:**',
    ...lines,
  ].join('\n');
}
