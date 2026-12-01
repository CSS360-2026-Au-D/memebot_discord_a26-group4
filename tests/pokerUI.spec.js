import { expect } from 'chai';
import { EventEmitter } from 'events';
import { Card } from '../src/games/cards/Card.js';
import {
  askAction, askDiscards, actionRows, actionText, parseRaise, discardRows,
} from '../src/games/poker/pokerUI.js';

// ---------------------------------------------------------------------------------
// Fake Discord pieces. Only the parts pokerUI.js actually touches are filled in.
// ---------------------------------------------------------------------------------

// A collector is an event emitter: the test emits 'collect' to simulate a click,
// and stop() emits 'end' like the real one does.
function fakeCollector() {
  const c = new EventEmitter();
  c.stopped = false;
  c.stop = () => { if (!c.stopped) { c.stopped = true; c.emit('end'); } };
  return c;
}

// A message remembers its edits and hands out one collector.
function fakeMessage(options) {
  const msg = { options, edits: [], collector: null };
  msg.edit = async (o) => { msg.edits.push(o); };
  msg.createMessageComponentCollector = () => (msg.collector = fakeCollector());
  return msg;
}

function fakeChannel() {
  const channel = { messages: [] };
  channel.send = async (options) => {
    const msg = fakeMessage(options);
    channel.messages.push(msg);
    return msg;
  };
  return channel;
}

// A click on the public "Take your turn" button. Replying with withResponse returns
// the private panel as a fake message, like discord.js does.
function fakeOpenClick(userId) {
  const click = { user: { id: userId }, replies: [], panel: null };
  click.reply = async (o) => {
    click.replies.push(o);
    if (o.withResponse) {
      click.panel = fakeMessage(o);
      return { resource: { message: click.panel } };
    }
  };
  click.editReply = async () => {};
  return click;
}

// A click inside the private panel: a button (customId) or the select menu (values).
function fakePanelClick({ customId, values, modalText } = {}) {
  const i = { id: 'click1', customId, values, user: { id: '111' }, updates: [], replies: [], modals: [] };
  i.isStringSelectMenu = () => Array.isArray(values);
  i.update = async (o) => { i.updates.push(o); };
  i.reply = async (o) => { i.replies.push(o); };
  i.showModal = async (m) => { i.modals.push(m); };
  // the popup: resolves with a fake submitted form, or rejects like a timeout if modalText is undefined
  i.awaitModalSubmit = async () => {
    if (modalText === undefined) throw new Error('time');
    const submit = { updates: [], replies: [] };
    submit.fields = { getTextInputValue: () => modalText };
    submit.update = async (o) => { submit.updates.push(o); };
    submit.reply = async (o) => { submit.replies.push(o); };
    i.submit = submit;
    return submit;
  };
  return i;
}

// let pending async handlers (awaits inside 'collect') finish
const tick = () => new Promise(resolve => setImmediate(resolve));

const alice = { id: '111', name: 'Alice' };
const hand = ['AS', 'KH', '7C', '7D', '2S'].map(s => Card.fromString(s));

// what playPoker passes as `view` when Alice owes 5 more and can raise
const owesView = {
  hand, chips: 95, bet: 5, pot: 15, toCall: 5, canCheck: false, canRaise: true,
  minRaiseTo: 20, maxRaiseTo: 100, currentBet: 10, error: null,
};

// open Alice's private panel on the first public message; returns { turnMsg, panel }
async function openPanel(channel) {
  await tick();
  const turnMsg = channel.messages[0];
  const click = fakeOpenClick('111');
  turnMsg.collector.emit('collect', click);
  await tick();
  return { turnMsg, panel: click.panel };
}

describe('Poker UI Unit Tests', () => {
  it('checks the panel text shows the hand, pot and amount to call', () => {
    const text = actionText(owesView);
    expect(text).to.include('A♠  K♥  7♣  7♦  2♠');
    expect(text).to.include('Pot: 15 · Your coins: 95 · 5 to call');
    expect(actionText({ ...owesView, error: 'illegal action, try again' })).to.include('⚠️ illegal action');
  });

  it('checks the buttons match what the player is allowed to do', () => {
    const labels = view => actionRows(view)[0].toJSON().components.map(b => [b.label, !!b.disabled]);
    expect(labels(owesView)).to.deep.equal([
      ['Fold', false], ['Call 5', false], ['Raise', false], ['All in (95)', false],
    ]);
    // nothing to call and nobody has bet: Check and Bet instead of Call and Raise
    expect(labels({ ...owesView, canCheck: true, toCall: 0, currentBet: 0 })).to.deep.equal([
      ['Fold', false], ['Check', false], ['Bet', false], ['All in (95)', false],
    ]);
    // calling uses all their coins and nobody is left to raise against
    expect(labels({ ...owesView, toCall: 95, canRaise: false })).to.deep.equal([
      ['Fold', false], ['Call 95 (all in)', false], ['Raise', true], ['All in (95)', true],
    ]);
  });

  it('checks raise amounts are whole numbers in the legal range', () => {
    expect(parseRaise('40', owesView)).to.equal(40);
    expect(parseRaise(' 100 ', owesView)).to.equal(100);
    expect(parseRaise('19', owesView)).to.equal(null);   // below the minimum raise
    expect(parseRaise('101', owesView)).to.equal(null);  // more than they have
    expect(parseRaise('25.5', owesView)).to.equal(null);
    expect(parseRaise('lots', owesView)).to.equal(null);
  });

  it('checks the discard menu lists all 5 cards and allows up to 3', () => {
    const [menuRow, keepRow] = discardRows({ hand, maxDiscard: 3 }).map(r => r.toJSON());
    const menu = menuRow.components[0];
    expect(menu.options.map(o => [o.label, o.value])).to.deep.equal([
      ['1. A♠', '0'], ['2. K♥', '1'], ['3. 7♣', '2'], ['4. 7♦', '3'], ['5. 2♠', '4'],
    ]);
    expect([menu.min_values, menu.max_values]).to.deep.equal([1, 3]);
    expect(keepRow.components[0].label).to.equal('Keep all 5');
  });

  it('checks only the acting player can open the panel, and a button click ends the turn', async () => {
    const channel = fakeChannel();
    const turn = askAction(channel, alice, owesView);
    await tick();
    const turnMsg = channel.messages[0];
    expect(turnMsg.options.content).to.equal("<@111>, it's your turn (60s).");

    // Bob clicks Alice's button: privately told no, no panel opened
    const bobClick = fakeOpenClick('222');
    turnMsg.collector.emit('collect', bobClick);
    await tick();
    expect(bobClick.replies[0].content).to.equal("It's Alice's turn, not yours.");
    expect(bobClick.panel).to.equal(null);

    // Alice clicks: she gets her private panel with her cards
    const { panel } = await openPanel(channel);
    expect(panel.options.content).to.include('A♠');
    expect(panel.options.flags).to.not.equal(undefined); // ephemeral

    // she presses Call
    const call = fakePanelClick({ customId: 'poker:call' });
    panel.collector.emit('collect', call);
    expect(await turn).to.deep.equal({ type: 'call' });
    expect(call.updates[0].components).to.deep.equal([]);                  // panel buttons removed
    expect(turnMsg.edits.at(-1)).to.deep.equal({ content: 'Alice has played.', components: [] });
  });

  it('checks a raise asks for the amount and rejects a bad one', async () => {
    const channel = fakeChannel();
    const turn = askAction(channel, alice, owesView);
    const { panel } = await openPanel(channel);

    // first try: too small, so she's told why and the turn keeps waiting
    const tooSmall = fakePanelClick({ customId: 'poker:raise', modalText: '5' });
    panel.collector.emit('collect', tooSmall);
    await tick();
    expect(tooSmall.modals).to.have.length(1);
    expect(tooSmall.submit.replies[0].content).to.equal('Enter a whole number from 20 to 100.');

    // second try: a legal raise
    const raise = fakePanelClick({ customId: 'poker:raise', modalText: '40' });
    panel.collector.emit('collect', raise);
    expect(await turn).to.deep.equal({ type: 'raise', amount: 40 });
  });

  it('checks closing the raise popup leaves the turn open', async () => {
    const channel = fakeChannel();
    const turn = askAction(channel, alice, owesView);
    const { panel } = await openPanel(channel);

    panel.collector.emit('collect', fakePanelClick({ customId: 'poker:raise' })); // popup closed, no submit
    await tick();
    panel.collector.emit('collect', fakePanelClick({ customId: 'poker:fold' }));
    expect(await turn).to.deep.equal({ type: 'fold' });
  });

  it('checks running out of time checks if free, otherwise folds', async () => {
    for (const [canCheck, expected] of [[true, 'check'], [false, 'fold']]) {
      const channel = fakeChannel();
      const turn = askAction(channel, alice, { ...owesView, canCheck });
      await tick();
      channel.messages[0].collector.stop(); // what the real collector does when its timer runs out
      expect(await turn).to.deep.equal({ type: expected });
      expect(channel.messages[0].edits.at(-1).content).to.equal('⏰ Alice ran out of time.');
    }
  });

  it('checks discards come back as card positions', async () => {
    const view = { hand, maxDiscard: 3 };

    const channel = fakeChannel();
    const turn = askDiscards(channel, alice, view);
    const { panel } = await openPanel(channel);
    const pick = fakePanelClick({ customId: 'poker:discard', values: ['1', '4'] });
    panel.collector.emit('collect', pick);
    expect(await turn).to.deep.equal([1, 4]);
    expect(pick.updates[0].content).to.include('Swapping K♥ 2♠');

    // "Keep all 5" button
    const channel2 = fakeChannel();
    const turn2 = askDiscards(channel2, alice, view);
    const opened = await openPanel(channel2);
    opened.panel.collector.emit('collect', fakePanelClick({ customId: 'poker:keep' }));
    expect(await turn2).to.deep.equal([]);

    // out of time keeps the hand
    const channel3 = fakeChannel();
    const turn3 = askDiscards(channel3, alice, view);
    await tick();
    channel3.messages[0].collector.stop();
    expect(await turn3).to.deep.equal([]);
  });
});