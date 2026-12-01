import { handleMessage } from '../games/blackjack/blackjack2.js';

export default {
  name: 'messageCreate',
  async execute(message) {
    await handleMessage(message);
  },
};
