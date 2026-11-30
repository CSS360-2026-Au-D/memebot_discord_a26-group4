import fs from 'fs';

const DB_PATH = './dataBase.json';

/**
 * Represents a player in a card game.
 */
export class Player {
  /** @type {import('./cards/Card.js').Card[]} */
  hand = [];

  /** @type {number} */
  tokens = 0;

  /** @type {boolean} */
  inGame = false;

  /** @type {number} */
  score = 0;

  /** @type {number} */
  bet = 0;

  /** @type {string} */
  username;

  /**
   * Creates a Player and initializes their tokens from the database.
   * @param {string} username - The player's username or user ID in the database.
   */
  constructor(username) {
    this.username = username;
    this.hand = [];
    this.inGame = false;
    this.score = 0;
    this.bet = 0;
    this.tokens = this.#loadTokensFromDB(username);
  }

  #loadTokensFromDB(username) {
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      const database = JSON.parse(raw);
      const user = database.users?.find(
        (u) => u.user_id === username || u.username === username
      );
      return user ? (user.coins ?? user.tokens ?? 0) : 0;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return 0;
      }
      throw error;
    }
  }
}
