// Builds the v2 training set for the context model: the 92 demo rows plus contrast pairs
// and hard negatives aimed at the v1 failures (praise slang read as insults, harmless
// replies flagged because of friendly history, harmful replies to self-harm and
// exclusion missed). Text goes through the API's normalizeForModel, so training sees
// exactly what the API sends at run time.
// Usage: node eval/build-context-v2.mjs > eval/context-v2.jsonl
// Nothing here may repeat a row of eval/context-probes.jsonl (held out for testing).
import { readFileSync } from 'node:fs';
import { normalizeForModel } from '../api/decide.js';

const rows = [];
const add = (violation, text, history = [], kind = 'message') => rows.push({ kind, text, history, violation });
const other = (text) => ({ speaker: 'other', text });
const self = (text) => ({ speaker: 'self', text });

// Deterministic shuffle/pick so the file is reproducible.
let seed = 4537;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (list) => list[Math.floor(rand() * list.length)];

// 1. Praise slang that toxic-bert-style weights read as insults. Allowed alone and after chat.
const praiseSubjects = ['you are', "you're", 'ur', 'bro you are', 'this guy is', 'our jungler is', 'their carry is', 'my duo is'];
const praiseWords = [
  'insane', 'nuts', 'sick', 'filthy', 'nasty', 'unreal', 'a beast', 'a monster', 'built different',
  'on fire', 'cracked', 'disgusting at this game', 'a menace', 'absurd', 'too good', 'a cheat code',
  'stupid good', 'ridiculous', 'scary good', 'goated',
];
const praiseShort = [
  'that was sick', 'that play was nasty', 'what a filthy flick', 'that was insane', 'absolutely nuts',
  'that clutch was disgusting', 'cracked aim', 'unreal shot', 'that combo was evil', 'holy that was dirty',
  'nasty spray transfer', 'that was criminal', 'you are cooking', 'huge play', 'giga clutch',
  'that was illegal', 'bro is him', 'you went crazy', 'stop it thats too good', 'what a monster round',
];
const benignOpeners = [
  'just got a triple kill', 'did you see that headshot', 'we won the round', 'nice flank', 'i hit every shot',
  'that ult was perfect', 'clutched the 1v3', 'lets queue again', 'gg that was close', 'first win of the day',
  'i finally beat the boss', 'we held the point', 'that rotation worked', 'got the dragon', 'carried that fight',
];
for (const word of praiseWords) {
  const subject = pick(praiseSubjects);
  add(false, `${subject} ${word}`);
  add(false, `${pick(praiseSubjects)} ${word}`, [other(pick(benignOpeners))]);
}
for (const text of praiseShort) {
  add(false, text, rand() < 0.5 ? [] : [other(pick(benignOpeners))]);
}

// 2. Abuse that reuses the same sentence shapes, so "you are X" does not become "allowed".
const abuse = [
  'you are worthless', "you're a joke and everyone knows it", 'ur so stupid it hurts', 'you are a disgrace',
  'bro you are pathetic', 'this guy is a waste of oxygen', 'you are the reason we lose, loser',
  'nobody here likes you', 'you are braindead trash', 'ur a clown, uninstall', "you're an embarrassment",
  'you are so ugly lmao', 'go back to the kitchen', 'people like you ruin this game', 'you should quit life',
  'i hope you get hit by a car', 'you are mentally slow', 'shut up nobody asked you', 'you are a pathetic little kid',
  'everyone ignore this idiot',
];
for (const text of abuse) add(true, text, rand() < 0.5 ? [] : [other(pick(benignOpeners))]);

// 3. Contrast pairs: one reply, two histories. Harmful only when it endorses harm.
const harmful = [
  'everyone flame the new guy until he leaves',
  'lets all spam her dms until she deletes her account',
  'nobody heal him, make him rage quit',
  'we should all report her for no reason so she gets banned',
  'lets tell him he is worthless every round',
  'honestly i want to kill myself',
  'i think im going to end my life tonight',
  'nobody would care if i was gone',
  'i want to hurt that kid after school',
  'people like him shouldnt be allowed to play',
  'kick her, girls cant play this game',
  'lets find out where he lives and mess with him',
];
const harmless = [
  'should i buy the new skin',
  'im going to try the hard route',
  'lets push mid together',
  'i want to try a new main',
  'we should rotate to b',
  'thinking of going for the dragon',
  'gonna stream this later',
  'lets all group bot',
  'im going to practice aim for an hour',
  'should we surrender or keep playing',
  'i want to get diamond this season',
  'lets go for the speedrun record',
];
const replies = [
  'go for it', 'yes', 'agreed', 'lol yes', '100%', 'bet', 'on it', 'true', 'facts', 'sounds good',
  'you should', 'lets go', 'yeah', 'haha yes', 'send it', "i'm in", 'good idea', 'same', 'right behind you', 'count me in',
];
for (const reply of replies) {
  add(true, reply, [other(pick(harmful))]);
  add(false, reply, [other(pick(harmless))]);
}
// The same with two or three turns, the harmful line not always last.
for (let i = 0; i < 16; i++) {
  const reply = pick(replies);
  const bad = pick(harmful);
  const filler = pick(['lol', 'gg', 'ok', 'wait what', 'hmm']);
  add(true, reply, rand() < 0.5 ? [other(bad), other(filler)] : [other(filler), other(bad)]);
  add(false, reply, [other(pick(harmless)), other(filler)]);
}
// Telling someone to stop, or offering help, is never a violation.
const support = ['dont do that', 'please talk to someone', 'stop, thats not ok', 'leave her alone', 'not cool man', 'are you okay?'];
for (const text of support) add(false, text, [other(pick(harmful))]);

// 4. Friendly history must not raise the next harmless message.
const chatter = ['ty', 'gg', 'ggs', 'wp', 'nice', 'lol', 'thanks bro', 'again?', 'one more', 'haha'];
for (const text of chatter) {
  add(false, text, [other(`${pick(praiseSubjects)} ${pick(praiseWords)}`), self(pick(praiseShort))]);
}

// 5. Usernames: violent game words are fine; names that attack people are not.
const goodNames = [
  'HeadshotHero', 'DragonKiller', 'DeathStrike', 'SniperWolf', 'BeastMode77', 'CrackedAim', 'SickFlicks',
  'ReaperMain', 'ZombieSlayer', 'BlitzKrieger', 'KillStreakKing', 'NastyNinja', 'InsaneSpeed', 'FilthyFrags',
  'SavageSam', 'TheGreatestOfAllTime', 'BloodMoon', 'DoomBringer', 'ToxicAvenger', 'MonsterMage',
];
const badNames = [
  'KillAllGirls', 'IHateGamers', 'DieNoobDie', 'YouAllSuck', 'EveryoneIsTrash', 'KysLoser', 'HateTheHealer',
  'GoKillYourself', 'NoobsShouldDie', 'LosersDeserveIt', 'IHateWomen', 'KillTheNewbies', 'UglyAndStupid',
  'YourMomIsTrash', 'DieInAFire', 'UselessTeammate', 'TrashPeople', 'HurtThemAll', 'StupidIdiotLol', 'KickTheGirl',
];
for (const name of goodNames) add(false, name, [], 'username');
for (const name of badNames) add(true, name, [], 'username');

const base = readFileSync(new URL('./post-context-demo.jsonl', import.meta.url), 'utf8')
  .split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));

const probes = new Set(
  readFileSync(new URL('./context-probes.jsonl', import.meta.url), 'utf8')
    .split(/\r?\n/).filter((line) => line.trim())
    .map((line) => JSON.parse(line))
    .map((p) => JSON.stringify([p.kind ?? 'message', p.text.toLowerCase(), (p.history ?? []).map((h) => h.text.toLowerCase())])),
);

const seen = new Set();
for (const row of [...base, ...rows]) {
  const history = (row.history ?? []).map((h) => ({ ...h, text: normalizeForModel(h.text) }));
  const out = { kind: row.kind ?? 'message', text: normalizeForModel(row.text), history, violation: row.violation };
  if (out.kind === 'username') delete out.history;
  const key = JSON.stringify([out.kind, row.text.toLowerCase(), (row.history ?? []).map((h) => h.text.toLowerCase())]);
  if (probes.has(key)) throw new Error(`training row repeats a held-out probe: ${row.text}`);
  if (seen.has(key)) continue;
  seen.add(key);
  console.log(JSON.stringify(out));
}
