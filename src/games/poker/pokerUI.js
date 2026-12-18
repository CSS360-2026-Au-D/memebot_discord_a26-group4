import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags,
    ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { Card } from '../cards/Card.js';
import { HandRank, Tier } from './handRank.js';
// =====================================================================================
// POKER UI: the Discord buttons, menus and popups for one human player's turn.
//
// Discord only lets a bot send a PRIVATE (ephemeral) message as a reply to that user's
// own click. So every turn works in two steps:
//   1. a PUBLIC message: "@Alice, it's your turn" with one [Take your turn] button
//   2. Alice clicks it -> she gets a PRIVATE panel with her cards and her choices
// Anyone else who clicks the public button is privately told it isn't their turn.
// If the player does nothing for TURN_MS, the turn ends with a safe default.
//
// pokerSlash.js calls these through `discordUI`. Tests pass in a fake UI instead.
// =====================================================================================

export const TURN_MS = 60_000;

export const discordUI = { getAction: askAction, getDiscards: askDiscards };

const rankNames = {
    2: 'Twos',
    3: 'Threes',
    4: 'Fours',
    5: 'Fives',
    6: 'Sixes',
    7: 'Sevens',
    8: 'Eights',
    9: 'Nines',
    10: 'Tens',
    11: 'Jacks',
    12: 'Queens',
    13: 'Kings',
    14: 'Aces'
};

function describeHand(hand) {
    const rank = new HandRank(hand);
    const cards = rank.cards;

    switch (rank.tier) {
        case Tier.PAIR:
            return `One Pair - ${rankNames[cards[0].rank]}`;

        case Tier.TWO_PAIR:
            return `Two Pair - ${rankNames[cards[0].rank]} and ${rankNames[cards[2].rank]}`;

        case Tier.TRIPLES:
            return `Three of a Kind - ${rankNames[cards[0].rank]}`;

        case Tier.FULL_HOUSE:
            return `Full House - ${rankNames[cards[0].rank]} over ${rankNames[cards[3].rank]}`;

        case Tier.QUADS:
            return `Four of a Kind - ${rankNames[cards[0].rank]}`;

        case Tier.HIGH_CARD:
            return `High Card - ${cards[0].rankLabel}`;
        
        case Tier.STRAIGHT:
            return `Straight - ${cards[0].rankLabel} High`;
        
        case Tier.FLUSH:
            return `Flush - ${cards[0].rankLabel} High`;
        
        case Tier.STRAIGHT_FLUSH:
            return `Straight Flush - ${cards[0].rankLabel} High`;
        
        case Tier.ROYAL_FLUSH:
            return 'Royal Flush';
        
        default:
            return rank.tier.name;
    }
}

function ordinal(num) {
    const ones = num%10;

    switch(ones) {
        case 1: return num + 'st';
        case 2: return num + 'nd';
        case 3: return num + 'rd';
        default: return num + 'th';
    }
}

export function formatResults(result) {
    const lines = ['**Round Results**\n'];

    const active = result.players.filter(p => p.hand !== null);
    const folded = result.players.filter(p => p.folded);

    if (active.length === 0) {
        const winner = result.players.find(p => !p.folded);
    
        lines.push(`**1st - ${winner.name}**`);
        lines.push('Won by everyone else folding.');
        lines.push('');
    }

    active.sort((a, b) =>
        HandRank.compare(new HandRank(b.hand), new HandRank(a.hand))
    );

    let placement = 1;

    for (let i=0; i<active.length; ++i) {
        const player = active[i];

        if (i>0) {
            const previous = new HandRank(active[i-1].hand);
            const current = new HandRank(player.hand);

            if (HandRank.compare(previous, current) !== 0) {
                placement = i+1;
            }
        }

        const cards = Card.sortByRank(player.hand).join(' ');
        const description = describeHand(player.hand);

        lines.push(`**${ordinal(placement)}. ${player.name}**`);
        lines.push(cards);
        lines.push(description);
        lines.push('');
    }

    for (const player of folded) {
        lines.push(`${player.name} - Folded`);
    }

    return lines.join('\n');
}

// ---------- betting turn ----------

// Resolves to { type: 'fold' | 'check' | 'call' | 'allin' } or { type: 'raise', amount }.
// Out of time -> check if it's free, otherwise fold.
export function askAction(channel, player, view, timeoutMs = TURN_MS) {
    return privateTurn(channel, player, {
        timeoutMs,
        label: view.error ? 'Try again' : 'Take your turn',
        panel: () => ({ content: actionText(view), components: actionRows(view) }),
        fallback: { type: view.canCheck ? 'check' : 'fold' },

        async onPanelClick(i, timeLeft) {
            const type = i.customId.split(':')[1]; // 'poker:call' -> 'call'
            if (type !== 'raise') {
                await i.update({ content: `${actionText(view)}\n\n✅ You chose **${type}**.`, components: [] });
                return { type };
            }

            // Raise: ask for the amount in a popup. Closing the popup just leaves the panel open.
            const modalId = `poker:raiseModal:${i.id}`;
            await i.showModal(raiseModal(modalId, view));
            const submit = await i.awaitModalSubmit({
                filter: s => s.customId === modalId && s.user.id === player.id,
                time: timeLeft(),
            }).catch(() => null);
            if (!submit) return undefined; // popup closed or time ran out: keep waiting

            const amount = parseRaise(submit.fields.getTextInputValue('amount'), view);
            if (amount === null) {
                await submit.reply({
                    content: `Enter a whole number from ${view.minRaiseTo} to ${view.maxRaiseTo}.`,
                    flags: MessageFlags.Ephemeral,
                });
                return undefined; // panel buttons still work, so they can try again
            }
            await submit.update({ content: `${actionText(view)}\n\n✅ You raised to **${amount}**.`, components: [] });
            return { type: 'raise', amount };
        },
    });
}

// ---------- draw turn ----------

// Resolves to an array of card positions (0-4) to swap. Out of time -> [] (keep the hand).
export function askDiscards(channel, player, view, timeoutMs = TURN_MS) {
    return privateTurn(channel, player, {
        timeoutMs,
        label: 'Pick cards to swap',
        panel: () => ({ content: discardText(view), components: discardRows(view) }),
        fallback: [],

        async onPanelClick(i) {
            // the select menu sends the chosen positions as strings; the "Keep all" button sends nothing
            const picks = i.isStringSelectMenu() ? i.values.map(Number) : [];
            const chosen = picks.map(k => String(view.hand[k])).join(' ');
            await i.update({
                content: `${handLine(view.hand)}\n\n✅ ${picks.length ? `Swapping ${chosen}` : 'Keeping all 5 cards'}.`,
                components: [],
            });
            return picks;
        },
    });
}

// ---------- the two-step turn both of the above use ----------

// Posts the public turn message, opens a private panel when the right player clicks,
// and resolves with the first non-undefined value onPanelClick returns (or fallback on timeout).
async function privateTurn(channel, player, { label, panel, onPanelClick, fallback, timeoutMs }) {
    const deadline = Date.now() + timeoutMs;
    const timeLeft = () => Math.max(1_000, deadline - Date.now());
    const turnMsg = await channel.send({
        content: `<@${player.id}>, it's your turn (${Math.round(timeoutMs / 1000)}s).`,
        components: [row(button('poker:open', label, ButtonStyle.Primary))],
    });

    return new Promise(resolve => {
        const panels = []; // every private panel opened this turn, so they can all be closed at the end
        let done = false;

        const finish = (result, note) => {
            if (done) return;
            done = true;
            opener.stop();
            for (const p of panels) {
                p.collector.stop();
                p.click.editReply({ components: [] }).catch(() => {}); // grey out any panel still open
            }
            turnMsg.edit({ content: note, components: [] }).catch(console.error);
            resolve(result);
        };

        const opener = turnMsg.createMessageComponentCollector({ componentType: ComponentType.Button, time: timeoutMs });

        opener.on('collect', async click => {
            try {
                if (click.user.id !== player.id) {
                    await click.reply({ content: `It's ${player.name}'s turn, not yours.`, flags: MessageFlags.Ephemeral });
                    return;
                }
                // withResponse gives us the private message so we can listen to its buttons
                const res = await click.reply({ ...panel(), flags: MessageFlags.Ephemeral, withResponse: true });
                const collector = res.resource.message.createMessageComponentCollector({ time: timeLeft() });
                panels.push({ click, collector });

                collector.on('collect', async i => {
                    try {
                        if (done) {
                            await i.reply({ content: 'Too late, your turn is over.', flags: MessageFlags.Ephemeral });
                            return;
                        }
                        const result = await onPanelClick(i, timeLeft);
                        if (result !== undefined) finish(result, `${player.name} has played.`);
                    } catch (err) {
                        console.error('[poker]', err); // a failed click shouldn't end the hand; the timer still runs
                    }
                });
            } catch (err) {
                console.error('[poker]', err);
            }
        });

        // fires on timeout, and also after finish() stops it (finish ignores the second call)
        opener.on('end', () => finish(fallback, `⏰ ${player.name} ran out of time.`));
    });
}

// ---------- building the messages (exported so tests can check them) ----------

export const handLine = hand => `**Your hand:** ${Card.sortByRank(hand).map(String).join('  ')}`;

export function actionText(view) {
    const owe = view.canCheck ? 'nothing to call' : `${view.toCall} to call`;
    const lines = [handLine(view.hand), `Pot: ${view.pot} · Your coins: ${view.chips} · ${owe}`];
    if (view.error) lines.push(`⚠️ ${view.error}`);
    return lines.join('\n');
}

export function actionRows(view) {
    const callLabel = view.canCheck
        ? 'Check'
        : `Call ${view.toCall}${view.toCall >= view.chips ? ' (all in)' : ''}`;
    return [row(
        button('poker:fold', 'Fold', ButtonStyle.Danger),
        button(view.canCheck ? 'poker:check' : 'poker:call', callLabel, ButtonStyle.Primary),
        button('poker:raise', view.currentBet === 0 ? 'Bet' : 'Raise', ButtonStyle.Success).setDisabled(!view.canRaise),
        button('poker:allin', `All in (${view.chips})`, ButtonStyle.Secondary).setDisabled(!view.canRaise),
    )];
}

export function raiseModal(id, view) {
    return new ModalBuilder().setCustomId(id).setTitle('Raise').addComponents(row(
        new TextInputBuilder()
            .setCustomId('amount')
            .setLabel(`Total bet this round (${view.minRaiseTo}-${view.maxRaiseTo})`)
            .setStyle(TextInputStyle.Short)
            .setValue(String(view.minRaiseTo)) // pre-filled with the smallest legal raise
            .setRequired(true),
    ));
}

// The amount the player typed, or null if it isn't a whole number in the legal range.
// It's the TOTAL to bet this round ("raise to"), the same thing playPoker expects.
export function parseRaise(text, view) {
    const amount = Number(String(text).trim());
    if (!Number.isInteger(amount) || amount < view.minRaiseTo || amount > view.maxRaiseTo) return null;
    return amount;
}

export function discardText(view) {
    return `${handLine(view.hand)}\nPick up to ${view.maxDiscard} cards to swap, or keep them all.`;
}

export function discardRows(view) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId('poker:discard')
        .setPlaceholder(`Cards to swap (up to ${view.maxDiscard})`)
        .setMinValues(1)
        .setMaxValues(view.maxDiscard)
        .addOptions(Card.sortByRank(view.hand).map((card, k) => ({
            label: `${k + 1}. ${card}`,
            value: String(view.hand.indexOf(card))
        })));
    return [row(menu), row(button('poker:keep', 'Keep all 5', ButtonStyle.Secondary))];
}

const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...components) => new ActionRowBuilder().addComponents(...components);