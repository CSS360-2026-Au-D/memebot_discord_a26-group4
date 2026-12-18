import { promises as fs } from 'fs';
const path = './dataBase.json';

// Helper function to safely read the database
export async function loadDB() {
    try {
        const data = await fs.readFile(path, 'utf8');
        return JSON.parse(data);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return { users: [] };
        }
        throw error;
    }
}

// Helper function to write the updated database state
export async function updateDB(dbData) {
    try {
        const jsonString = JSON.stringify(dbData, null, 2);
        await fs.writeFile(path, jsonString, 'utf8');
    } catch (error) {
        console.error("Error writing file:", error);
    }
}

// Synchronous check against the loaded in-memory database array
export function doesUserExist(dbData, memberId) {
    const user = dbData.users.find(u => u.user_id === memberId);
    return !!user; // Returns true if found, false if undefined
}

// Default record for a user who is new to the database
export function createUser(memberId) {
    return {
        user_id: memberId,
        dailyCheckin: false,
        coins: 0,
        wins: 0,
        losses: 0,
    };
}
// ---------- NEW: database lock ----------
// Runs database work one job at a time so two read-modify-write cycles can't overlap.
// Inside a locked job, call loadDB/updateDB directly. Never call another locked function.
let dbLock = Promise.resolve();
export function withDBLock(fn) {
    const run = dbLock.then(fn);
    dbLock = run.catch(() => {}); // a failed job must not block the next one
    return run;
}

// ---------- NEW: coin transfer ----------
// Moves `amount` coins from one user to another.
// Returns { ok: true, fromBalance, toBalance } or { ok: false, reason, balance? }
export function transferCoins(fromId, toId, amount) {
    return withDBLock(async () => {
        if (!Number.isInteger(amount) || amount <= 0) return { ok: false, reason: 'invalid_amount' };
        if (fromId === toId) return { ok: false, reason: 'self' };

        const database = await loadDB();
        const sender = database.users.find(u => u.user_id === fromId);
        const balance = sender?.coins ?? 0;
        if (balance < amount) return { ok: false, reason: 'insufficient', balance };

        let receiver = database.users.find(u => u.user_id === toId);
        if (!receiver) {
            receiver = createUser(toId);
            database.users.push(receiver);
        }

        sender.coins -= amount;
        receiver.coins = (receiver.coins ?? 0) + amount;
        await updateDB(database);
        return { ok: true, fromBalance: sender.coins, toBalance: receiver.coins };
    });
}
// Records the result of one finished game for a user.
// outcome is 'win' or 'loss'; anything else (e.g. 'push') leaves the record unchanged.
// Users missing from the database are added, and older records without
// wins/losses fields start counting from 0.
export async function recordGameResult(memberId, outcome) {
    if (outcome !== 'win' && outcome !== 'loss') return;

    const database = await loadDB();
    let user = database.users.find(u => u.user_id === memberId);
    if (!user) {
        user = createUser(memberId);
        database.users.push(user);
    }

    const field = outcome === 'win' ? 'wins' : 'losses';
    user[field] = (user[field] ?? 0) + 1;

    await updateDB(database);
}

// Orchestrator function to handle adding a user safely
export async function addUserToDataBase(memberId) {
    // 1. Pull the freshest state from the file
    const database = await loadDB();
    
    // 2. Check if the user is already present
    if (!doesUserExist(database, memberId)) {
        database.users.push(createUser(memberId));
        
        // 3. Commit the change back to the file
        await updateDB(database);
        console.log(`Successfully registered user: ${memberId}`);
    } else {
        console.log(`User ${memberId} already exists in database.`);
    }
}
