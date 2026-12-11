import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';

export const BET_PRESETS = [10, 25, 50, 100];

/**
 * Checks whether a Discord user matches the active Blackjack player.
 * @param {{ id?: string, username?: string } | undefined} user
 * @param {{ username: string }} player
 * @returns {boolean}
 */
function isMatchingPlayer(user, player) {
  if (!user || !player) return false;
  return user.id === player.username || user.username === player.username;
}

/**
 * Builds the button row for placing a Blackjack bet (preset chip amounts + custom modal trigger).
 * @param {{ tokens: number }} player
 * @param {number} [minBet=10]
 * @returns {ActionRowBuilder[]}
 */
export function buildBetRows(player, minBet = 10) {
  const tokens = Number.isFinite(player?.tokens) ? player.tokens : 0;
  const presetButtons = BET_PRESETS.map((amount) =>
    new ButtonBuilder()
      .setCustomId(`bj:bet:${amount}`)
      .setLabel(`Bet ${amount}`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(tokens < amount || amount < minBet)
  );

  const customButton = new ButtonBuilder()
    .setCustomId('bj:bet:custom')
    .setLabel('Custom Bet')
    .setStyle(ButtonStyle.Secondary);

  return [new ActionRowBuilder().addComponents(...presetButtons, customButton)];
}

/**
 * Builds the modal popup used when a player clicks "Custom Bet".
 * @param {string} modalId
 * @param {{ tokens: number }} player
 * @param {number} [minBet=10]
 * @returns {ModalBuilder}
 */
export function buildBetModal(modalId, player, minBet = 10) {
  const tokens = Number.isFinite(player?.tokens) ? player.tokens : 0;
  const label = `Bet amount (${minBet}-${tokens})`.slice(0, 45);

  return new ModalBuilder()
    .setCustomId(modalId)
    .setTitle('Place Your Bet')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('betAmount')
          .setLabel(label)
          .setStyle(TextInputStyle.Short)
          .setPlaceholder(String(minBet))
          .setRequired(true)
      )
    );
}

/**
 * Builds the button row for a player's turn (Hit, Stand, and Split).
 * @param {{ canSplit?: boolean }} [options]
 * @returns {ActionRowBuilder[]}
 */
export function buildTurnRows({ canSplit = false } = {}) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('bj:turn:hit')
        .setLabel('Hit')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('bj:turn:stand')
        .setLabel('Stand')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('bj:turn:split')
        .setLabel('Split')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(!canSplit)
    ),
  ];
}

/**
 * Collects a single valid interaction from the active player on the game embed message.
 * Replies ephemerally if another user clicks a button, and resolves null on timeout.
 * @param {import('discord.js').Message} gameMessage
 * @param {{ username: string }} player
 * @param {string} playerName
 * @param {number} timeoutMs
 * @param {(i: import('discord.js').ButtonInteraction, timeLeft: () => number, isDone: () => boolean) => Promise<string | undefined>} onClick
 * @returns {Promise<string | null>}
 */
function collectPlayerAction(gameMessage, player, playerName, timeoutMs, onClick) {
  const deadline = Date.now() + timeoutMs;
  const timeLeft = () => Math.max(1_000, deadline - Date.now());
  const collector = gameMessage.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: timeoutMs,
  });

  return new Promise((resolve) => {
    let done = false;

    const finish = (value) => {
      if (done) return;
      done = true;
      collector.stop('done');
      resolve(value);
    };

    collector.on('collect', async (i) => {
      try {
        if (done) {
          await i.reply({
            content: 'This turn has already ended.',
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }

        if (!isMatchingPlayer(i.user, player)) {
          await i.reply({
            content: `It's ${playerName}'s turn, not yours.`,
            flags: MessageFlags.Ephemeral,
          }).catch(() => {});
          return;
        }

        const result = await onClick(i, timeLeft, () => done);
        if (result !== undefined) {
          finish(result);
        }
      } catch (err) {
        console.error('[blackjack]', err);
      }
    });

    collector.on('end', () => finish(null));
  });
}

/**
 * Waits for the active player to pick a preset bet button or submit the custom bet modal.
 * @param {import('discord.js').Message} gameMessage
 * @param {{ username: string, tokens: number }} player
 * @param {string} playerName
 * @param {number} [timeoutMs=30000]
 * @param {number} [minBet=10]
 * @returns {Promise<string | null>}
 */
export function awaitBetInput(gameMessage, player, playerName, timeoutMs = 30000, minBet = 10) {
  return collectPlayerAction(gameMessage, player, playerName, timeoutMs, async (i, timeLeft, isDone) => {
    if (i.customId === 'bj:bet:custom') {
      const modalId = `bj:betModal:${i.id}`;
      await i.showModal(buildBetModal(modalId, player, minBet));
      const submit = await i
        .awaitModalSubmit({
          filter: (s) => s.customId === modalId && s.user?.id === i.user?.id,
          time: timeLeft(),
        })
        .catch(() => null);

      if (!submit || isDone()) return undefined;
      if (typeof submit.deferUpdate === 'function') {
        await submit.deferUpdate().catch(() => {});
      }
      return submit.fields.getTextInputValue('betAmount');
    }

    if (i.customId?.startsWith('bj:bet:')) {
      if (typeof i.deferUpdate === 'function') {
        await i.deferUpdate().catch(() => {});
      }
      return i.customId.slice('bj:bet:'.length);
    }

    return undefined;
  });
}

/**
 * Waits for the active player to click Hit, Stand, or Split on the game embed.
 * @param {import('discord.js').Message} gameMessage
 * @param {{ username: string }} player
 * @param {string} playerName
 * @param {number} [timeoutMs=30000]
 * @returns {Promise<string | null>}
 */
export function awaitTurnAction(gameMessage, player, playerName, timeoutMs = 30000) {
  return collectPlayerAction(gameMessage, player, playerName, timeoutMs, async (i) => {
    if (i.customId?.startsWith('bj:turn:')) {
      if (typeof i.deferUpdate === 'function') {
        await i.deferUpdate().catch(() => {});
      }
      return i.customId.slice('bj:turn:'.length);
    }

    return undefined;
  });
}
