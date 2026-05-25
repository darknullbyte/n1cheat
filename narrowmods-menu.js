(function () {
    'use strict';

    // ── PHYSICS CONSTANTS (measured from game) ─────────────
    const GRAVITY    = -30.0;
    const ARROW_SPD  = 80.0;
    function jitterDest(dest, amount = 1.5) {
        return {
            x: dest.x + (Math.random() - 0.5) * amount * 2,
            y: dest.y,
            z: dest.z + (Math.random() - 0.5) * amount * 2,
        };
    }
    const SUB_STEP = 0.016;

    // ── CALLED BY LOADER ONCE HOOK + FETCH ARE BOTH READY ──
    window._nmStart = function () {
        console.log('%c🏹 NarrowMods v13.0 — menu loaded', 'color:#88ff88;font-size:14px;font-weight:bold');
        setTimeout(startMods, 500);
    };

    // ── CALLED BY LOADER WHEN GAME RESETS (new match) ──────
    window._nmOnGameReset = function (newCtx) {
        window._nmCtx = newCtx;
        if (typeof mods !== 'undefined' && mods.autoFlag) {
            autoFlagRunning = false;
            clearInterval(autoFlagInt); autoFlagInt = null;
            autoFlagPhase = 'getEnemyFlag';
            setTimeout(() => {
                autoFlagRunning = true;
                runAutoFlag();
                showStatus('🔁 Auto flag reset for new match');
            }, 1000);
        }
    };

    // ── MOD STATE ─────────────────────────────────────────
    const mods = {
        speed: false, highjump: false, noclip: false, fly: false,
        nofriction: false, lowgravity: false, infjump: false,
        superbig: false, supersmall: false, alwayssprint: false, blink: false,
        slideBoost: false, gravFlip: false, waterWalk: false,
        autoclick: false, fastreload: false, fullcharge: false,
        killaura: false, ghostmode: false, flagburst: false,
        antikick: false, slowmo: false, autoAssist: false,
        shieldBurst: false, multiShot: false, stunTrail: false,
        bodyguard: false, chargeSnipe: false,
        esp: false, healthBars: false, snapLines: false,
        flagEsp: false, arrowEsp: false, arrowArc: false,
        teamIndicator: false, skeletonLines: false, offscreenArrows: false,
        cosmeticCycle: false,
        spectating: false,
        instantFlag: false,
        autoFlag: false,
    };

    const V = {
        walkSpeed: 100, flagWalkSpeed: 100, jumpForce: 18,
        flySpeed: 14, gravLift: 0.4, slowMoScale: 0.3,
        playerBig: 1.8, playerSmall: 0.3, frictionBoost: 1.03,
        flagBurstSpeed: 34, blinkDist: 4, slideForce: 22,
    };

    let intervals = {}, spaceHeld = false, ctrlHeld = false;
    let menuCollapsed = true, lastHealth = 1;
    let blinkCD = 0, slideCD = 0;
    let spectateTarget = null, spectateList = [], spectateIdx = 0;
    let aimbotActive = false, isShiftDown = false, aimbotFov = 30;
    let fovCanvas = null, fovCtx = null;
    let espCanvas = null, espCtx = null;

    // Teleport system
    const MAX_TP_SLOTS = 3;
    let tpSlots = [null, null, null];
    let tpLerping = false;
    let tpTarget     = null;
    let tpTargetLive = null;
    const TP_STEP = 0.3;
    let tpOnArrival  = null;
    let autoFlagRunning = false;
    let autoFlagPhase   = 'getEnemyFlag';
    let autoFlagInt     = null;

    // Cosmetic cycle state
    let cosmeticInt = null;
    const HAIR_COLORS = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff, 0xffffff, 0x000000, 0xff8800, 0x8800ff];
    const SKIN_COLORS = [0xffe0b2, 0xffccaa, 0xd2691e, 0x8b4513, 0xffeedd, 0xffd5b0];
    let cosIdx = 0;

    // ── ACCESSORS (always read from window._nmCtx set by loader hook) ─
    const getPlayer  = () => { try { return window._nmCtx?.gameManager?.activeGame?.getMyPlayer?.(); } catch { return null; } };
    const getPhysics = () => { try { return window._nmCtx?.gameManager?.activeGame?.physics; } catch { return null; } };
    const getGame    = () => { try { return window._nmCtx?.gameManager?.activeGame; } catch { return null; } };
    const getMain    = () => window._nmGameMain;
    const getGameFov = () => { try { return getMain()?.cam?.cam?.fov ?? 60; } catch { return 60; } };

    let activeShooter = null;
    const SHOOTER_MODS = ['killaura', 'arrowRain', 'multiShot', 'bodyguard', 'shieldBurst'];

    function getEnemies(me) {
        try {
            const map = window._nmCtx?.gameManager?.activeGame?.players;
            if (!map) return [];
            const all = map instanceof Map ? [...map.values()] : Object.values(map);
            return all.filter(p => p !== me && !p.dead && p.teamId !== me.teamId);
        } catch { return []; }
    }

    function getAllOtherPlayers(me) {
        try {
            const map = window._nmCtx?.gameManager?.activeGame?.players;
            if (!map) return [];
            const all = map instanceof Map ? [...map.values()] : Object.values(map);
            return all.filter(p => p !== me);
        } catch { return []; }
    }

    // ── LOS CHECK ─────────────────────────────────────────
    function hasLOS(from, to) {
        const phys = getPhysics();
        if (!phys) return true;
        try {
            const ray = phys.getRayCastCache?.(from, to);
            if (!ray) return true;
            const hit = phys.rayCastMapColliders?.(ray, c => !c?.collider?.ignoreArrows);
            if (!hit) return true;
            return hit.dist >= Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) - 0.5;
        } catch { return true; }
    }

    // ── FIRE ARROW ────────────────────────────────────────
    function fireArrow(me, pos, dx, dy, dz, charge = 1) {
        const main = getMain();
        if (!main || !me?.hasOwnership) return false;
        try {
            const len = Math.hypot(dx, dy, dz);
            if (len < 0.001) return false;
            const dir = me.getShootDirection?.();
            if (!dir) return false;
            dir.set(dx / len, dy / len, dz / len);
            const id  = me.getSendArrowId?.();
            const g   = me.game ?? getGame();
            const obj = main.network.sendCreateArrow(g, me.id, { arrowId: id, pos, dir, fireAmount01: charge });
            if (obj) g?.arrowManager?.createArrow(me, obj);
            return true;
        } catch { return false; }
    }

    // ── CLEANUP HELPERS ───────────────────────────────────
    const cleanupNoclip = () => { const p = getPlayer(); if (p?.rigidBody) { p.rigidBody.noclip = false; p.rigidBody.fly = false; } };
    const cleanupFly    = () => { const p = getPlayer(); if (p?.rigidBody) { p.rigidBody.fly = false; p.rigidBody.noclip = false; } };
    const cleanupSlowMo = () => { const ph = getPhysics(); if (ph) ph.timeScale = 1; };
    const cleanupBig    = () => { const p = getPlayer(); if (p?.obj) p.obj.scale.set(1, 1, 1); };
    const cleanupSmall  = () => { const p = getPlayer(); if (p?.obj) p.obj.scale.set(1, 1, 1); };

    // ── TOGGLE ────────────────────────────────────────────
    function toggle(key, cleanup) {
        mods[key] = !mods[key];
        if (!mods[key] && cleanup) cleanup();
        updateUI();
    }

    const T = {
        speed:    () => { toggle('speed');    if (!mods.speed)   { const p = getPlayer(); if (p) { p.walkSpeed = 7; p.flagWalkSpeed = 5; p.airWalkSpeedMultiplier = 0.4; } } },
        highjump: () => { toggle('highjump'); if (!mods.highjump) { const p = getPlayer(); if (p) p.jumpForce = 9; } },
        noclip:       () => { if (!mods.noclip) { mods.fly = false; cleanupFly(); } toggle('noclip', cleanupNoclip); },
        fly:          () => { if (!mods.fly) { mods.noclip = false; cleanupNoclip(); } toggle('fly', cleanupFly); },
        nofriction:   () => toggle('nofriction'),
        lowgravity:   () => toggle('lowgravity'),
        infjump:      () => toggle('infjump'),
        superbig:     () => toggle('superbig', cleanupBig),
        supersmall:   () => toggle('supersmall', cleanupSmall),
        alwayssprint: () => toggle('alwayssprint'),
        blink:        () => toggle('blink'),
        slideBoost:   () => toggle('slideBoost'),
        gravFlip:     () => toggle('gravFlip'),
        waterWalk:    () => toggle('waterWalk'),
        autoclick:    () => { toggle('autoclick'); runAutoclick(); },
        fastreload:   () => toggle('fastreload'),
        fullcharge:   () => toggle('fullcharge'),
        killaura:     () => { toggle('killaura');     setActiveShooter('killaura');     runKillaura(); },
        ghostmode:    () => toggle('ghostmode'),
        flagburst:    () => toggle('flagburst'),
        antikick:     () => toggle('antikick'),
        slowmo:       () => { toggle('slowmo', cleanupSlowMo); if (mods.slowmo) applySlowMo(true); },
        autoAssist:   () => { toggle('autoAssist');   setActiveShooter('autoAssist');   runAutoAssist(); },
        shieldBurst:  () => { toggle('shieldBurst');  setActiveShooter('shieldBurst'); },
        multiShot:    () => { toggle('multiShot');    setActiveShooter('multiShot'); },
        stunTrail:    () => toggle('stunTrail'),
        bodyguard:    () => { toggle('bodyguard');    setActiveShooter('bodyguard');    runBodyguard(); },
        chargeSnipe:  () => toggle('chargeSnipe'),
        esp:          () => toggle('esp'),
        healthBars:   () => toggle('healthBars'),
        snapLines:    () => toggle('snapLines'),
        flagEsp:      () => toggle('flagEsp'),
        arrowEsp:     () => toggle('arrowEsp'),
        arrowArc:     () => toggle('arrowArc'),
        teamIndicator:   () => toggle('teamIndicator'),
        skeletonLines:   () => toggle('skeletonLines'),
        offscreenArrows: () => toggle('offscreenArrows'),
        cosmeticCycle:   () => { toggle('cosmeticCycle'); runCosmeticCycle(); },
        instantFlag:  () => toggle('instantFlag'),
        autoFlag: () => {
            toggle('autoFlag');
            autoFlagRunning = mods.autoFlag;
            autoFlagPhase   = 'getEnemyFlag';
            runAutoFlag();
        },
    };

    function setActiveShooter(key) {
        if (mods[key]) {
            activeShooter = key;
        } else {
            if (activeShooter === key) {
                activeShooter = SHOOTER_MODS.find(k => k !== key && mods[k]) ?? null;
            }
        }
        showStatus(activeShooter ? `🏹 Shooter: ${activeShooter}` : 'No active shooter');
    }

    function canShoot(modKey) {
        return activeShooter === modKey;
    }

    // ── NOCLIP METHODS ────────────────────────────────────
    const NOCLIP_METHOD = 2;

    function noclipMethod1(player) {
        const rb = player.rigidBody;
        if (!rb) return;
        rb.noclip = true; rb.fly = false;
        if (!rb.isOnFloor) {
            rb.velocity.y = Math.max((rb.velocity.y ?? 0) + GRAVITY * 0.016, -40);
        }
        const phys = getPhysics();
        let onGround = false;
        if (phys) {
            try {
                const from = { x: rb.pos.x, y: rb.pos.y + 0.5, z: rb.pos.z };
                const to   = { x: rb.pos.x, y: rb.pos.y - 1.0, z: rb.pos.z };
                const ray  = phys.getRayCastCache?.(from, to);
                const hit  = ray ? phys.rayCastMapColliders?.(ray, () => true) : null;
                if (hit?.dist !== undefined) {
                    const floorY = from.y - hit.dist;
                    if (rb.pos.y <= floorY + 0.1) {
                        rb.pos.y = floorY + 0.02;
                        if ((rb.velocity.y ?? 0) < 0) rb.velocity.y = 0;
                        onGround = true;
                    }
                }
            } catch { /* not ready */ }
        }
        rb.isOnFloor = onGround;
        rb.isOnJumpableCollider = onGround;
        if (onGround) { rb.lastFloorTouchTime = Date.now(); rb.inAirAfterJump = false; }
        rb.pos.x += (rb.velocity.x ?? 0) * 0.016;
        rb.pos.z += (rb.velocity.z ?? 0) * 0.016;
        if (!onGround) rb.pos.y += (rb.velocity.y ?? 0) * 0.016;
        if (player.pos) player.pos.copy(rb.pos);
    }

    let noclipSafeY = null;
    function noclipMethod2(player) {
        const rb = player.rigidBody;
        if (!rb) return;
        rb.noclip = true; rb.fly = false;
        if (rb.isOnFloor || rb.isOnJumpableCollider) noclipSafeY = rb.pos.y;
        rb.velocity.y = Math.max((rb.velocity.y ?? 0) + GRAVITY * 0.016, -40);
        if (noclipSafeY !== null) {
            rb.pos.y += (rb.velocity.y ?? 0) * 0.016;
            if (rb.pos.y < noclipSafeY) {
                rb.pos.y = noclipSafeY; rb.velocity.y = 0;
                rb.isOnFloor = true; rb.isOnJumpableCollider = true;
                rb.inAirAfterJump = false; rb.lastFloorTouchTime = Date.now();
            }
        }
        rb.pos.x += (rb.velocity.x ?? 0) * 0.016;
        rb.pos.z += (rb.velocity.z ?? 0) * 0.016;
        if (player.pos) player.pos.copy(rb.pos);
    }

    function noclipMethod3(player) {
        const rb = player.rigidBody;
        if (!rb) return;
        rb.noclip = true; rb.fly = true;
        rb.velocity.y = Math.max((rb.velocity.y ?? 0) + GRAVITY * 0.016, -40);
        const phys = getPhysics();
        if (!phys) return;
        try {
            const from = { x: rb.pos.x, y: rb.pos.y + 0.3, z: rb.pos.z };
            const to   = { x: rb.pos.x, y: rb.pos.y - 0.8, z: rb.pos.z };
            const ray  = phys.getRayCastCache?.(from, to);
            if (!ray) return;
            const hit  = phys.rayCastMapColliders?.(ray, c => {
                if (c?.collider?.ignoreArrows === false) return true;
                if (c?.collider?.isSolid) return true;
                return true;
            });
            if (hit?.dist !== undefined) {
                const floorY = from.y - hit.dist;
                if (rb.pos.y <= floorY + 0.05) {
                    rb.pos.y = floorY + 0.02;
                    if ((rb.velocity.y ?? 0) < 0) rb.velocity.y = 0;
                    rb.isOnFloor = true; rb.isOnJumpableCollider = true;
                    rb.inAirAfterJump = false;
                    rb.lastFloorTouchTime = Date.now();
                    rb.lastJumpableColliderTouchTime = Date.now();
                } else {
                    rb.isOnFloor = false;
                    rb.pos.y += (rb.velocity.y ?? 0) * 0.016;
                }
            } else {
                rb.isOnFloor = false;
                rb.pos.y += (rb.velocity.y ?? 0) * 0.016;
            }
        } catch { /* not ready */ }
        if (player.pos) player.pos.copy(rb.pos);
    }

    function tickNoclip(player) {
        const m = window._nmNoclipMethod ?? NOCLIP_METHOD;
        if (m === 1) noclipMethod1(player);
        else if (m === 2) noclipMethod2(player);
        else noclipMethod3(player);
    }

    // ── FLY ───────────────────────────────────────────────
    function tickFly(player) {
        const rb = player.rigidBody;
        if (!rb) return;
        rb.fly = true; rb.noclip = false;
        if (rb.velocity) {
            rb.velocity.y = 0;
            if (spaceHeld) rb.velocity.y =  V.flySpeed;
            if (ctrlHeld)  rb.velocity.y = -V.flySpeed;
        }
    }

    // ── INF JUMP ──────────────────────────────────────────
    function tickInfJump(player) {
        const rb = player.rigidBody;
        if (!rb) return;
        rb.inAirAfterJump = false;
        rb.isOnJumpableCollider = true;
        rb.isOnFloor = true;
        rb.lastJumpableColliderTouchTime = Date.now();
        rb.lastFloorTouchTime = Date.now();
        if (player.lastJumpTime !== undefined) player.lastJumpTime = 0;
    }

    // ── FAST RELOAD ───────────────────────────────────────
    function tickFastReload(player) {
        const bw = player.bowWeapon;
        if (!bw) return;
        if (bw.lastFireUp          !== undefined) bw.lastFireUp          = 0;
        if (bw.lastFireTime        !== undefined) bw.lastFireTime        = 0;
        if (bw.lastShootTime       !== undefined) bw.lastShootTime       = 0;
        if (bw.lastActionDownStart !== undefined) bw.lastActionDownStart = 0;
        if (bw.lastFireDown        !== undefined) bw.lastFireDown        = 0;
        if (bw.shootOrLoadTimer    !== undefined) bw.shootOrLoadTimer    = 9999;
        if (bw.loadedArrowCount    !== undefined && bw.loadedArrowCount < 10) bw.loadedArrowCount = 10;
        if (bw.arrowCount          !== undefined) bw.arrowCount          = 3;
        if (bw.fireAmount01        !== undefined) bw.fireAmount01        = 1;
    }

    // ── WATER WALK ────────────────────────────────────────
    function tickWaterWalk(player) {
        const rb = player.rigidBody;
        if (!rb) return;
        if (rb.isInWater  !== undefined) rb.isInWater  = false;
        if (rb.isOnWater  !== undefined) rb.isOnWater  = false;
        if (rb.isSwimming !== undefined) rb.isSwimming = false;
        if (typeof rb.waterLevel !== 'undefined') rb.waterLevel = -99999;
        if (player.isInWater  !== undefined) player.isInWater  = false;
        if (player.isSwimming !== undefined) player.isSwimming = false;
        if (player.isDrowning !== undefined) player.isDrowning = false;
        if (player.takingWaterDamage !== undefined) player.takingWaterDamage = false;
        const game  = getGame();
        const waterY = game?.waterLevel ?? game?.mapWaterLevel ?? game?.map?.waterY ?? null;
        if (waterY !== null && rb.pos && rb.pos.y <= waterY + 0.3) {
            rb.pos.y = waterY + 0.3;
            if ((rb.velocity?.y ?? 0) < 0) rb.velocity.y = 0;
            rb.isOnFloor = true;
        }
    }

    // ── GHOST MODE ────────────────────────────────────────
    function tickGhostMode(player) {
        if (player.health < lastHealth) {
            const rb = player.rigidBody;
            if (rb?.velocity) {
                rb.velocity.x = (Math.random() < 0.5 ? 1 : -1) * 25;
                rb.velocity.y = 13;
            }
            const ph = getPhysics();
            if (ph) { ph.timeScale = 0.35; setTimeout(() => { if (ph) ph.timeScale = 1; }, 700); }
        }
    }

    // ── BLINK / SLIDE ─────────────────────────────────────
    function doBlink(player) {
        if (Date.now() < blinkCD) return;
        const rb = player.rigidBody;
        if (!rb) return;
        const yaw = player.lookRot?.x ?? 0;
        rb.pos.x += Math.sin(yaw - Math.PI) * V.blinkDist;
        rb.pos.z += Math.cos(yaw - Math.PI) * V.blinkDist;
        if (player.pos) player.pos.copy(rb.pos);
        blinkCD = Date.now() + 100;
        showStatus('⚡ Blink!');
    }

    function doSlide(player) {
        if (Date.now() < slideCD) return;
        const rb = player.rigidBody;
        if (!rb?.velocity) return;
        const spd = Math.hypot(rb.velocity.x, rb.velocity.z);
        if (spd < 1) return;
        rb.velocity.x = (rb.velocity.x / spd) * V.slideForce;
        rb.velocity.z = (rb.velocity.z / spd) * V.slideForce;
        rb.velocity.y = -2;
        slideCD = Date.now() + 1500;
        showStatus('🛷 Slide!');
    }

    // ── TELEPORT LERP ─────────────────────────────────────
    function startTeleportLerp(targetPos, onArrival, livePlayerRef) {
        if (tpLerping) return;
        tpTarget     = { ...targetPos };
        tpTargetLive = livePlayerRef ?? null;
        tpLerping    = true;
        tpOnArrival  = onArrival ?? null;
        const p = getPlayer();
        if (p?.rigidBody) { p.rigidBody.noclip = true; p.rigidBody.fly = true; }
        mods.noclip = true;
        updateUI();
        showStatus('🚀 Teleporting...');
    }

    function tickTeleportLerp(player) {
        if (!tpLerping) return;
        const rb = player.rigidBody;
        if (!rb) return;
        rb.noclip = true;
        if (tpTargetLive) {
            const lp = tpTargetLive.pos ?? tpTargetLive.rigidBody?.pos;
            if (lp) tpTarget = { x: lp.x, y: lp.y, z: lp.z };
            if (tpTargetLive.dead || !lp) {
                tpLerping = false; tpTarget = null; tpTargetLive = null;
                rb.noclip = false; mods.noclip = false;
                updateUI(); showStatus('Target lost — cancelled'); return;
            }
        }
        if (!tpTarget) { tpLerping = false; return; }
        const dx = tpTarget.x - rb.pos.x;
        const dy = tpTarget.y - rb.pos.y;
        const dz = tpTarget.z - rb.pos.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist <= 0.5 && !tpTargetLive) {
            rb.velocity.set(0, 0, 0);
            tpLerping = false; tpTarget = null;
            rb.noclip = false; mods.noclip = false;
            updateUI(); showStatus('✅ Arrived');
            if (tpOnArrival) { tpOnArrival(); tpOnArrival = null; }
            return;
        }
        if (dist <= 1.5 && tpTargetLive) {
            tpTargetLive = null; tpLerping = false; tpTarget = null;
            rb.noclip = false; mods.noclip = false;
            rb.velocity.set(0, 0, 0);
            updateUI(); showStatus('✅ Arrived at player'); return;
        }
        const speed = 10;
        rb.velocity.x = (dx / dist) * speed;
        rb.velocity.y = (dy / dist) * speed;
        rb.velocity.z = (dz / dist) * speed;
        rb.fly = true;
    }

    function saveTPSlot(i) {
        const p = getPlayer();
        if (!p?.pos) { showStatus('No player!'); return; }
        tpSlots[i] = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
        showStatus(`Slot ${i + 1} saved @ ${fmt(tpSlots[i])}`);
        renderTPPanel();
    }

    function goToTPSlot(i) {
        const s = tpSlots[i];
        if (!s) { showStatus(`Slot ${i + 1} empty`); return; }
        startTeleportLerp(s);
    }

    function setTPSlotFromInput(i, x, y, z) {
        const nx = parseFloat(x), ny = parseFloat(y), nz = parseFloat(z);
        if (isNaN(nx) || isNaN(ny) || isNaN(nz)) { showStatus('Invalid coords'); return; }
        tpSlots[i] = { x: nx, y: ny, z: nz };
        showStatus(`Slot ${i + 1} set to ${fmt(tpSlots[i])}`);
        renderTPPanel();
    }

    function goToFlag(flagIdx) {
        const game = getGame();
        const flag = game?.flags?.[flagIdx];
        if (!flag) { showStatus(`Flag ${flagIdx} not found`); return; }
        const fp = flag.position ?? flag.pos;
        if (!fp) { showStatus('Flag pos unknown'); return; }
        startTeleportLerp({ x: fp.x, y: fp.y + 0.5, z: fp.z });
    }

    function getFlag(index) {
        const game = getGame();
        const flag  = game?.flags?.[index];
        if (!flag) return null;
        return flag.position ?? flag.pos ?? null;
    }

    function runAutoFlag() {
        clearInterval(autoFlagInt); autoFlagInt = null;
        if (!autoFlagRunning) {
            tpLerping = false; tpTarget = null; tpTargetLive = null;
            mods.noclip = false; cleanupNoclip(); updateUI();
            showStatus('🏳 Auto-flag stopped');
            clearInterval(window._flagCarrierKillInt);
            return;
        }
        clearInterval(window._flagCarrierKillInt);
        if (autoFlagRunning) {
            window._flagCarrierKillInt = setInterval(() => {
                if (!autoFlagRunning) { clearInterval(window._flagCarrierKillInt); return; }
                killFlagCarrier();
            }, 500);
        }
        autoFlagInt = setInterval(() => {
            if (tpLerping) return;
            const me = getPlayer();
            if (!me) return;
            const game  = getGame();
            const flags = game?.flags;
            if (!flags?.length) return;

            if (autoFlagPhase === 'getEnemyFlag') {
                let enemyFlagObj = null;
                for (const f of flags) {
                    if (f.teamId !== undefined && f.teamId !== me.teamId) { enemyFlagObj = f; break; }
                }
                if (!enemyFlagObj) enemyFlagObj = flags[1] ?? flags[0];
                if (!enemyFlagObj) { showStatus('❌ Enemy flag not found'); return; }

                const enemyFlag = enemyFlagObj.position ?? enemyFlagObj.pos;
                if (!enemyFlag) return;

                killFlagCarrier();

                const allPlayers = [...(game.players instanceof Map ? game.players.values() : Object.values(game.players ?? {}))];
                const teammateCarrying = allPlayers.find(p =>
                    p.teamId === me.teamId && p !== me && p.holdingFlag &&
                    p.holdingFlag.teamId !== me.teamId
                );

                if (teammateCarrying) {
                    const dest = jitterDest({ x: enemyFlag.x, y: enemyFlag.y + 0.5, z: enemyFlag.z }, 1.2);
                    showStatus('⏳ Teammate has flag — waiting at spawn...');
                    startTeleportLerp(dest, () => { updateUI(); });
                    return;
                }

                const enemyCarrier = allPlayers.find(p => p.holdingFlag && p.teamId !== me.teamId && p.holdingFlag.teamId !== me.teamId && !p.dead);
                let dest;
                if (enemyCarrier) {
                    const cp = enemyCarrier.pos ?? enemyCarrier.rigidBody?.pos;
                    if (!cp) return;
                    dest = jitterDest({ x: cp.x, y: cp.y + 0.5, z: cp.z }, 1.2);
                    showStatus('🏃 Chasing flag carrier...');
                } else {
                    dest = jitterDest({ x: enemyFlag.x, y: enemyFlag.y + 0.5, z: enemyFlag.z }, 1.2);
                    showStatus('🏃 Going for enemy flag...');
                }

                startTeleportLerp(dest, () => {
                    updateUI();
                    showStatus('👀 Flag grabbed — heading home...');
                    let lookTimer = 0;
                    const lookInt = setInterval(() => {
                        const p  = getPlayer();
                        const hf = game?.flags?.find(f => f.teamId === p?.teamId);
                        const hp = hf?.position ?? hf?.pos;
                        if (p && hp) {
                            const dx = hp.x - (p.pos?.x ?? 0), dy = hp.y - (p.pos?.y ?? 0), dz = hp.z - (p.pos?.z ?? 0);
                            p.lookRot.y = Math.atan2(dy, Math.hypot(dx, dz));
                            p.lookRot.x = Math.atan2(dx, dz) + Math.PI;
                        }
                        lookTimer += 100;
                        if (lookTimer >= 800) {
                            clearInterval(lookInt);
                            autoFlagRunning = true;
                            autoFlagPhase   = 'returnHome';
                            showStatus('🔁 Returning home...');
                        }
                    }, 100);
                });

            } else if (autoFlagPhase === 'returnHome') {
                let homeFlag = null;
                for (const f of flags) {
                    const fp = f.position ?? f.pos;
                    if (!fp) continue;
                    if (f.teamId !== undefined && f.teamId === me.teamId) { homeFlag = fp; break; }
                }
                if (!homeFlag) homeFlag = flags[0]?.position ?? flags[0]?.pos;
                if (!homeFlag) { showStatus('❌ Home flag not found'); return; }
                showStatus('🏃 Returning home...');
                startTeleportLerp(jitterDest({ x: homeFlag.x, y: homeFlag.y + 0.5, z: homeFlag.z }, 1.0), () => {
                    autoFlagRunning = false;
                    mods.noclip = false; cleanupNoclip(); updateUI();
                    setTimeout(() => {
                        autoFlagRunning = true;
                        autoFlagPhase   = 'getEnemyFlag';
                        showStatus('🔁 Looping...');
                    }, 600);
                });
            }
        }, 60);
    }

    function killFlagCarrier() {
        const me = getPlayer();
        if (!me || !me.hasOwnership) return;
        const game = getGame();
        if (!game) return;
        const carrier = [...(game.players instanceof Map ? game.players.values() : Object.values(game.players ?? {}))].find(p =>
            p.holdingFlag && p.teamId !== me.teamId && !p.dead &&
            p.holdingFlag.teamId === me.teamId
        );
        if (!carrier) return;
        const myPos = me.getCamPos?.();
        const ep    = carrier.getCamPos?.() ?? carrier.pos;
        if (!myPos || !ep) return;
        const dist = Math.hypot(ep.x - myPos.x, ep.y - myPos.y, ep.z - myPos.z);
        const t    = dist / ARROW_SPD;
        const rb   = carrier.rigidBody;
        fireArrow(me, myPos,
            ep.x + (rb?.velocity?.x ?? 0) * t - myPos.x,
            ep.y + (rb?.velocity?.y ?? 0) * t + 0.25 - myPos.y,
            ep.z + (rb?.velocity?.z ?? 0) * t - myPos.z
        );
        showStatus('🏹 Shooting my flag carrier!');
    }

    function goToPlayer(playerId) {
        const game   = getGame();
        const target = game?.players?.get?.(playerId);
        if (!target || target.dead) { showStatus('Player not found/dead'); return; }
        const tp = target.pos ?? target.rigidBody?.pos;
        if (!tp) return;
        startTeleportLerp({ x: tp.x, y: tp.y, z: tp.z }, null, target);
    }

    function fmt(p) { return `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`; }

    function tickGravFlip(player) {
        const rb = player.rigidBody;
        if (rb?.velocity) rb.velocity.y = Math.min((rb.velocity.y ?? 0) + 40 * 0.016, 12);
    }

    // ── SMART MULTI-SHOT ──────────────────────────────────
    let lastFireAmt = 0, multiShotCD = 0;
    function tickMultiShot(player) {
        if (!canShoot('multiShot')) return;
        const bw = player.bowWeapon;
        if (!bw) return;
        const cur = bw.fireAmount01 ?? 0;
        if (lastFireAmt > 0.5 && cur < 0.1 && Date.now() > multiShotCD) {
            multiShotCD = Date.now() + 400;
            const myPos = player.getCamPos?.();
            if (!myPos) { lastFireAmt = cur; return; }
            const targets = getEnemies(player)
                .map(e => { const ep = e.getCamPos?.() ?? e.pos; if (!ep) return null; return { e, ep, dist: Math.hypot(ep.x - myPos.x, ep.y - myPos.y, ep.z - myPos.z) }; })
                .filter(Boolean).sort((a, b) => a.dist - b.dist).slice(0, 3);
            targets.forEach(({ e, ep, dist }) => {
                const t  = dist / ARROW_SPD;
                const rb = e.rigidBody;
                const vx = rb?.velocity?.x ?? 0, vy = rb?.velocity?.y ?? 0, vz = rb?.velocity?.z ?? 0;
                fireArrow(player, myPos, ep.x + vx * t - myPos.x, ep.y + vy * t + 0.2 - myPos.y, ep.z + vz * t - myPos.z);
            });
        }
        lastFireAmt = cur;
    }

    // ── KILL AURA ─────────────────────────────────────────
    let killauraInt = null, killauraLastFire = 0;
    function runKillaura() {
        clearInterval(killauraInt); killauraInt = null;
        if (!mods.killaura) return;
        killauraInt = setInterval(() => {
            if (!canShoot('killaura')) return;
            const me = getPlayer();
            if (!me || me.dead || !me.hasOwnership) return;
            const myPos = me.getCamPos?.();
            if (!myPos) return;
            if (Date.now() - killauraLastFire < 600) return;
            let best = null, bestScore = -Infinity;
            for (const e of getEnemies(me)) {
                const ep = e.getCamPos?.();
                if (!ep || !hasLOS(myPos, ep)) continue;
                const dist  = Math.hypot(ep.x - myPos.x, ep.y - myPos.y, ep.z - myPos.z);
                const score = (1 - (e.health ?? 1)) * 200 + Math.max(0, 80 - dist);
                if (score > bestScore) { bestScore = score; best = e; }
            }
            if (!best) return;
            killauraLastFire = Date.now();
            const ep = best.getCamPos?.();
            if (!ep) return;
            const dist = Math.hypot(ep.x - myPos.x, ep.y - myPos.y, ep.z - myPos.z);
            const t    = dist / ARROW_SPD;
            const rb   = best.rigidBody;
            fireArrow(me, myPos,
                ep.x + (rb?.velocity?.x ?? 0) * t - myPos.x,
                ep.y + (rb?.velocity?.y ?? 0) * t + 0.25 - myPos.y,
                ep.z + (rb?.velocity?.z ?? 0) * t - myPos.z);
        }, 600);
    }

    // ── AUTO ASSIST ───────────────────────────────────────
    let autoAssistInt = null;
    function runAutoAssist() {
        clearInterval(autoAssistInt); autoAssistInt = null;
        if (!mods.autoAssist) return;
        autoAssistInt = setInterval(() => {
            if (!canShoot('autoAssist')) return;
            const me = getPlayer();
            if (!me || me.dead || !me.hasOwnership) return;
            const myP = me.pos;
            if (!myP) return;
            const game = getGame();
            let attackerId = null;
            if (game?.arrowManager?.arrows) {
                outer: for (const [sid, amap] of game.arrowManager.arrows) {
                    const shooter = game.players?.get?.(sid);
                    if (!shooter || shooter.teamId === me.teamId) continue;
                    for (const arrow of amap.values()) {
                        if (arrow.consumed) continue;
                        const ap = arrow.obj?.position, ld = arrow.lookDirection;
                        if (!ap || !ld) continue;
                        const toMe = { x: myP.x - ap.x, y: myP.y - ap.y, z: myP.z - ap.z };
                        const len  = Math.hypot(toMe.x, toMe.y, toMe.z);
                        if (len > 20) continue;
                        const dot = (ld.x*toMe.x + ld.y*toMe.y + ld.z*toMe.z) / len;
                        if (dot > 0.5) { attackerId = sid; break outer; }
                    }
                }
            }
            let best = null, bestScore = -Infinity;
            for (const e of getEnemies(me)) {
                const ep = e.pos ?? e.rigidBody?.pos;
                if (!ep) continue;
                const dist  = Math.hypot(ep.x - myP.x, ep.y - myP.y, ep.z - myP.z);
                let score   = 0;
                score -= dist * 0.5;
                score += (1 - (e.health ?? 1)) * 300;
                if (e.holdingFlag) score += 500;
                if (e.id === attackerId) score += 400;
                if (score > bestScore) { bestScore = score; best = e; }
            }
            if (!best) return;
            const ep = best.pos ?? best.rigidBody?.pos;
            if (!ep) return;
            const rb  = best.rigidBody;
            const vx  = rb?.velocity?.x ?? 0, vy = rb?.velocity?.y ?? 0, vz = rb?.velocity?.z ?? 0;
            const spd = Math.hypot(vx, vz);
            const nx  = spd > 0.1 ? vx / spd : 1;
            const nz  = spd > 0.1 ? vz / spd : 0;
            const spawn = { x: ep.x - nx * 5, y: ep.y + 0.9, z: ep.z - nz * 5 };
            const dist  = 5;
            const t     = dist / ARROW_SPD;
            fireArrow(me, spawn,
                ep.x + vx*t - spawn.x,
                ep.y + vy*t + 0.9 - spawn.y,
                ep.z + vz*t - spawn.z, 1);
        }, 1300);
    }

    // ── SHIELD BURST ──────────────────────────────────────
    let shieldBurstCD = 0;
    function tickShieldBurst(player) {
        if (!canShoot('shieldBurst')) return;
        if (player.health < lastHealth && Date.now() > shieldBurstCD) {
            shieldBurstCD = Date.now() + 3000;
            const myPos = player.getCamPos?.();
            if (!myPos) return;
            let best = null, minD = Infinity;
            for (const e of getEnemies(player)) {
                const ep = e.getCamPos?.();
                if (!ep) continue;
                const d = Math.hypot(ep.x - myPos.x, ep.y - myPos.y, ep.z - myPos.z);
                if (d < minD) { minD = d; best = e; }
            }
            if (!best) return;
            for (let i = 0; i < 3; i++) {
                setTimeout(() => {
                    const me = getPlayer();
                    if (!me || me.dead || best.dead) return;
                    const pos = me.getCamPos?.(), ep = best.getCamPos?.();
                    if (!pos || !ep) return;
                    fireArrow(me, pos, ep.x - pos.x, ep.y - pos.y, ep.z - pos.z);
                    showStatus(`🛡 Counter ${i + 1}/3`);
                }, i * 600);
            }
        }
    }

    // ── STUN TRAIL ────────────────────────────────────────
    let lastStunAmt = 0, stunCD = 0;
    function tickStunTrail(player) {
        const bw = player.bowWeapon;
        if (!bw) return;
        const cur = bw.fireAmount01 ?? 0;
        if (lastStunAmt > 0.5 && cur < 0.1 && Date.now() > stunCD) {
            stunCD = Date.now() + 800;
            const ph = getPhysics();
            if (ph) { ph.timeScale = 0.5; setTimeout(() => { if (ph) ph.timeScale = 1; }, 400); }
        }
        lastStunAmt = cur;
    }

    // ── AUTOCLICK ─────────────────────────────────────────
    function runAutoclick() {
        clearInterval(intervals.autoclick);
        if (mods.autoclick) intervals.autoclick = setInterval(() => {
            const p = getPlayer(); if (p?.bowWeapon) p.bowWeapon.shootArrow?.(1);
        }, 700);
    }

    // ── BODYGUARD ─────────────────────────────────────────
    let bodyguardInt = null;
    let bodyguardReturnPos    = null;
    let bodyguardReturning    = false;
    let bodyguardCounterCD    = 0;
    let bodyguardDodgeUp      = true;
    let bodyguardDodgeTimer   = null;
    let bodyguardDodgeActive  = false;
    let bodyguardDodgeStart   = 0;
    let bodyguardReturnStart  = 0;
    let bodyguardReturnFailed = false;
    let bodyguardLastArrowCount = 0;
    let bodyguardRapidFireCD  = 0;
    let bodyguardInMatchEnd   = false;
    const BODYGUARD_RETURN_TIMEOUT = 1000;

    let bodyguardWatchInt = null;
    function startBodyguardWatcher() {
        clearInterval(bodyguardWatchInt);
        bodyguardWatchInt = setInterval(() => {
            const game = getGame();
            const me   = getPlayer();
            const matchEnded =
                game?.gamePhase === 'ended'   || game?.gamePhase === 'end' ||
                game?.gamePhase === 'lobby'   || game?.gameState === 'ended' ||
                game?.isGameOver === true     || game?.ended === true ||
                game?.matchEnded === true     ||
                game?.disconnected === true   || game?.wasKicked === true ||
                (!game && window._nmCtx?.gameManager) || !window._nmCtx?.gameManager?.activeGame;
            if (matchEnded && !bodyguardInMatchEnd) {
                bodyguardInMatchEnd = true;
                resetBodyguardState(true);
                showStatus('🛡 Match ended — bodyguard reset');
            } else if (!matchEnded) {
                bodyguardInMatchEnd = false;
            }
            if (me && me.health >= 1 && lastHealth <= 0) resetBodyguardState(false);
        }, 500);
    }

    function resetBodyguardState(full) {
        bodyguardReturning      = false;
        bodyguardReturnPos      = null;
        bodyguardDodgeUp        = true;
        bodyguardDodgeActive    = false;
        bodyguardReturnFailed   = false;
        bodyguardLastArrowCount = 0;
        bodyguardRapidFireCD    = 0;
        clearTimeout(bodyguardDodgeTimer);
        bodyguardDodgeTimer = null;
        if (mods._bodyguardNoclip) {
            mods._bodyguardNoclip = false;
            mods.noclip = false;
            cleanupNoclip();
        }
    }

    function runBodyguard() {
        clearInterval(bodyguardInt); bodyguardInt = null;
        if (!mods.bodyguard) { clearInterval(bodyguardWatchInt); resetBodyguardState(true); return; }
        startBodyguardWatcher();

        bodyguardInt = setInterval(() => {
            const me = getPlayer();
            if (!me || me.dead) { resetBodyguardState(false); return; }
            const game = getGame();
            if (!game?.arrowManager?.arrows) return;
            const myPos = me.pos;
            if (!myPos) return;
            const rb = me.rigidBody;

            const needsNoclip = bodyguardDodgeActive || bodyguardReturning;
            if (needsNoclip) {
                if (rb) { rb.noclip = true; rb.fly = false; }
                mods._bodyguardNoclip = true; mods.noclip = true;
            } else if (mods._bodyguardNoclip) {
                mods._bodyguardNoclip = false; mods.noclip = false; cleanupNoclip();
            }

            let threats = [];
            for (const [sid, amap] of game.arrowManager.arrows) {
                const shooter = game.players?.get?.(sid);
                if (!shooter || shooter.teamId === me.teamId) continue;
                for (const arrow of amap.values()) {
                    if (arrow.consumed || arrow.didHitPlayer) continue;
                    const ap = arrow.obj?.position, ld = arrow.lookDirection;
                    if (!ap || !ld) continue;
                    const toMe = { x: myPos.x - ap.x, y: myPos.y - ap.y, z: myPos.z - ap.z };
                    const len  = Math.hypot(toMe.x, toMe.y, toMe.z);
                    if (len > 18 || len < 0.001) continue;
                    const dot = (ld.x*toMe.x + ld.y*toMe.y + ld.z*toMe.z) / len;
                    if (dot < 0.65) continue;
                    threats.push({ arrow, shooter, ld, tti: len / ARROW_SPD, dist: len });
                }
            }
            threats.sort((a, b) => a.tti - b.tti);

            const isRapidFire = threats.length > 1 || Date.now() < bodyguardRapidFireCD;
            if (threats.length > bodyguardLastArrowCount && threats.length > 0) bodyguardRapidFireCD = Date.now() + 1200;
            bodyguardLastArrowCount = threats.length;
            const primaryThreat = threats[0] ?? null;

            let savedPosHot = false;
            if (bodyguardReturnPos) {
                for (const { arrow, ld } of threats) {
                    const ap = arrow.obj?.position;
                    if (!ap || !ld) continue;
                    const toSaved = { x: bodyguardReturnPos.x - ap.x, y: bodyguardReturnPos.y - ap.y, z: bodyguardReturnPos.z - ap.z };
                    const tLen    = Math.hypot(toSaved.x, toSaved.y, toSaved.z);
                    if (tLen < 0.001) continue;
                    const dot = (ld.x*toSaved.x + ld.y*toSaved.y + ld.z*toSaved.z) / tLen;
                    if (dot > 0.85 && tLen < 12) { savedPosHot = true; break; }
                }
            }

            function getVerticalVel(base) { return bodyguardDodgeUp ? base : -base; }
            function scheduleDirFlip() {
                clearTimeout(bodyguardDodgeTimer);
                bodyguardDodgeTimer = setTimeout(() => { bodyguardDodgeUp = !bodyguardDodgeUp; scheduleDirFlip(); }, 600);
            }

            function executeDodge(ld, shooter, tti, isRapid) {
                if (!rb) return;
                if (!bodyguardReturnPos) bodyguardReturnPos = { x: myPos.x, y: myPos.y, z: myPos.z };
                bodyguardReturning = false; bodyguardReturnFailed = false;
                bodyguardDodgeActive = true; bodyguardDodgeStart = Date.now();
                mods._bodyguardNoclip = true; mods.noclip = true;
                rb.noclip = true; rb.fly = false;

                const side1x =  ld.z, side1z = -ld.x;
                const side2x = -ld.z, side2z =  ld.x;
                const sp = shooter?.pos ?? shooter?.rigidBody?.pos;
                let sx = side1x, sz = side1z;
                if (sp) {
                    const toShooter = { x: sp.x - myPos.x, z: sp.z - myPos.z };
                    if (side1x * toShooter.x + side1z * toShooter.z >= 0) { sx = side2x; sz = side2z; }
                }
                if (bodyguardReturnPos && !savedPosHot) {
                    const toSave = { x: bodyguardReturnPos.x - myPos.x, z: bodyguardReturnPos.z - myPos.z };
                    const tLen   = Math.hypot(toSave.x, toSave.z);
                    if (tLen > 0.5) {
                        sx = sx * 0.6 + (toSave.x / tLen) * 0.4;
                        sz = sz * 0.6 + (toSave.z / tLen) * 0.4;
                        const bl = Math.hypot(sx, sz);
                        if (bl > 0.001) { sx /= bl; sz /= bl; }
                    }
                }
                if (isRapid && Math.random() < 0.4) { sx = -sx; sz = -sz; }
                const needed   = isRapid ? 1.2 : 0.8;
                const rawForce = needed / Math.max(tti, 0.05);
                const force    = Math.min(rawForce * 1.4, isRapid ? 32 : 24);
                const vertBase = Math.min(rawForce * 0.5, isRapid ? 10 : 7);
                rb.velocity.x = sx * force; rb.velocity.z = sz * force;
                rb.velocity.y = getVerticalVel(vertBase);
                scheduleDirFlip();
                const dodgeWindow = Math.max(180, tti * 1000 + (isRapid ? 300 : 150));
                setTimeout(() => {
                    bodyguardDodgeActive = false;
                    if (bodyguardReturnPos && threats.length === 0) {
                        bodyguardReturning = true; bodyguardReturnStart = Date.now();
                    } else if (bodyguardReturnPos && threats.length > 0) {
                        bodyguardReturning = false;
                    }
                }, dodgeWindow);
                showStatus(`🛡 ${isRapid ? 'RAPID ' : ''}Dodge f=${Math.round(force)} tti=${Math.round(tti*1000)}ms`);
            }

            if (primaryThreat) {
                executeDodge(primaryThreat.ld, primaryThreat.shooter, primaryThreat.tti, isRapidFire);
                setTimeout(() => {
                    if (!canShoot('bodyguard')) return;
                    if (Date.now() < bodyguardCounterCD) return;
                    bodyguardCounterCD = Date.now() + 1000;
                    const myP = getPlayer();
                    if (!myP || myP.dead || primaryThreat.shooter?.dead) return;
                    const fp = myP.getCamPos?.(), sp = primaryThreat.shooter?.getCamPos?.();
                    if (!fp || !sp) return;
                    const dx = sp.x-fp.x, dy = sp.y-fp.y, dz = sp.z-fp.z;
                    const d  = Math.hypot(dx, dy, dz), t = d / ARROW_SPD;
                    const srb = primaryThreat.shooter?.rigidBody;
                    fireArrow(myP, fp,
                        dx + (srb?.velocity?.x ?? 0) * t,
                        dy + (srb?.velocity?.y ?? 0) * t,
                        dz + (srb?.velocity?.z ?? 0) * t);
                    showStatus('🛡 Counter!');
                }, 0);
            }

            if (!primaryThreat) {
                for (const e of getEnemies(me)) {
                    const ep = e.pos ?? e.rigidBody?.pos;
                    if (!ep) continue;
                    const dx = myPos.x - ep.x, dz = myPos.z - ep.z;
                    const d  = Math.hypot(dx, dz);
                    if (d < 3 && d > 0.01) {
                        const fakeLD = { x: -(dx/d), y: 0, z: -(dz/d) };
                        executeDodge(fakeLD, e, 0.3, false);
                        showStatus('🛡 Melee dodge!'); break;
                    }
                }
            }

            if (bodyguardReturnPos && !bodyguardDodgeActive && !primaryThreat && !savedPosHot) {
                if (!bodyguardReturning) { bodyguardReturning = true; bodyguardReturnStart = Date.now(); }
            }

            if (bodyguardReturning && bodyguardReturnPos && !bodyguardDodgeActive) {
                const elapsed = Date.now() - bodyguardReturnStart;
                if (savedPosHot || primaryThreat) return;
                if (elapsed > BODYGUARD_RETURN_TIMEOUT) {
                    rb?.velocity?.set?.(0, 0, 0);
                    bodyguardReturning = false; bodyguardReturnPos = null;
                    mods._bodyguardNoclip = false; mods.noclip = false; cleanupNoclip();
                    showStatus('🛡 Return timed out — gave up');
                } else if (rb) {
                    const dx = bodyguardReturnPos.x - rb.pos.x;
                    const dy = bodyguardReturnPos.y - rb.pos.y;
                    const dz = bodyguardReturnPos.z - rb.pos.z;
                    const d3 = Math.hypot(dx, dy, dz);
                    if (d3 < 0.35) {
                        rb.velocity.set(0, 0, 0);
                        bodyguardReturning = false; bodyguardReturnPos = null;
                        showStatus('🛡 Back in position');
                    } else {
                        const returnSpeed = Math.min(d3 * 10, 30);
                        rb.velocity.x = (dx / d3) * returnSpeed;
                        rb.velocity.y = (dy / d3) * returnSpeed;
                        rb.velocity.z = (dz / d3) * returnSpeed;
                    }
                }
            }
        }, 0);
    }

    // ── CHARGE SNIPE ──────────────────────────────────────
    let chargeSnipeCD = 0;
    function tickChargeSnipe(player) {
        const bw = player.bowWeapon;
        if (!bw) return;
        if (bw.fireAmount01 !== undefined) bw.fireAmount01 = 1;
        if (aimbotActive && Date.now() > chargeSnipeCD) {
            bw.shootArrow?.(1);
            chargeSnipeCD = Date.now() + 600;
        }
    }

    // ── COSMETIC CYCLE ────────────────────────────────────
    function runCosmeticCycle() {
        clearInterval(cosmeticInt); cosmeticInt = null;
        if (!mods.cosmeticCycle) return;
        cosmeticInt = setInterval(() => {
            const me = getPlayer();
            if (!me) return;
            cosIdx = (cosIdx + 1) % HAIR_COLORS.length;
            try {
                if (me.hairColor !== undefined) me.hairColor = HAIR_COLORS[cosIdx];
                if (me.skinColor !== undefined) me.skinColor = SKIN_COLORS[cosIdx % SKIN_COLORS.length];
                const cos = me.cosmetics ?? me.cosmeticsData ?? me.selectedCosmetics;
                if (cos) {
                    if (cos.hairColor !== undefined) cos.hairColor = HAIR_COLORS[cosIdx];
                    if (cos.skinColor !== undefined) cos.skinColor = SKIN_COLORS[cosIdx % SKIN_COLORS.length];
                }
            } catch {}
            try {
                const root3d = me.obj ?? me.mesh ?? me.model ?? me.skeleton;
                if (root3d?.traverse) {
                    root3d.traverse(obj => {
                        if (!obj.isMesh) return;
                        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                        mats.forEach((mat, i) => {
                            if (!mat) return;
                            if (mat.color) { mat.color.setHex(HAIR_COLORS[(cosIdx + i) % HAIR_COLORS.length]); mat.needsUpdate = true; }
                        });
                    });
                } else if (me.obj?.material) {
                    const mats = Array.isArray(me.obj.material) ? me.obj.material : [me.obj.material];
                    mats.forEach((mat, i) => {
                        if (mat?.color) { mat.color.setHex(HAIR_COLORS[(cosIdx + i) % HAIR_COLORS.length]); mat.needsUpdate = true; }
                    });
                }
            } catch(e) { console.warn('[cosmetic]', e); }
            try { if (me.sendMyEquippedSkinData) me.sendMyEquippedSkinData(); } catch {}
        }, 120);
    }

    // ── SPECTATE ──────────────────────────────────────────
    function updateSpectateList() {
        const me = getPlayer();
        if (!me) return;
        spectateList = getAllOtherPlayers(me).filter(p => !p.dead);
    }
    function spectateNext() {
        updateSpectateList();
        if (!spectateList.length) { showStatus('No players'); return; }
        spectateIdx    = (spectateIdx + 1) % spectateList.length;
        spectateTarget = spectateList[spectateIdx];
        mods.spectating = true;
        showStatus(`👁 Player ${spectateIdx + 1}/${spectateList.length}`);
    }
    function spectatePrev() {
        updateSpectateList();
        if (!spectateList.length) return;
        spectateIdx    = (spectateIdx - 1 + spectateList.length) % spectateList.length;
        spectateTarget = spectateList[spectateIdx];
        mods.spectating = true;
        showStatus(`👁 Player ${spectateIdx + 1}/${spectateList.length}`);
    }
    function stopSpectate() {
        mods.spectating = false; spectateTarget = null;
        cleanupNoclip(); showStatus('Spectate off');
    }
    function tickSpectate(myPlayer) {
        if (!spectateTarget || spectateTarget.dead) {
            updateSpectateList();
            if (!spectateList.length) { stopSpectate(); return; }
            spectateTarget = spectateList[spectateIdx % spectateList.length];
        }
        const tPos = spectateTarget.getCamPos?.() ?? spectateTarget.pos;
        if (!tPos) return;
        const rb = myPlayer.rigidBody;
        if (rb) {
            rb.noclip = true; rb.fly = true;
            rb.pos.x = tPos.x; rb.pos.y = tPos.y + 2; rb.pos.z = tPos.z;
            rb.velocity.set(0, 0, 0);
            if (myPlayer.pos) myPlayer.pos.copy(rb.pos);
        }
        const myPos = myPlayer.getCamPos?.() ?? myPlayer.pos;
        if (!myPos) return;
        const dx = tPos.x - myPos.x, dy = tPos.y - myPos.y, dz = tPos.z - myPos.z;
        myPlayer.lookRot.y = Math.atan2(dy, Math.hypot(dx, dz));
        myPlayer.lookRot.x = Math.atan2(dx, dz) + Math.PI;
    }

    // ── SLOW MO ───────────────────────────────────────────
    function applySlowMo(on) {
        const ph = getPhysics(); if (ph) ph.timeScale = on ? V.slowMoScale : 1;
    }

    // ── AIMBOT ────────────────────────────────────────────
    function lookAngleTo(lookRot, dx, dy, dz) {
        const yaw  = lookRot.x - Math.PI, pitch = lookRot.y;
        const cosP = Math.cos(pitch);
        const fx   = Math.sin(yaw) * cosP, fy = Math.sin(pitch), fz = Math.cos(yaw) * cosP;
        const len  = Math.hypot(dx, dy, dz);
        if (len < 0.001) return 180;
        const dot = (fx*dx + fy*dy + fz*dz) / len;
        return Math.acos(Math.max(-1, Math.min(1, dot))) * (180 / Math.PI);
    }

    function predictImpactTime(myPos, targetPos, targetVel, charge) {
        const spd = ARROW_SPD * (0.4 + charge * 0.6);
        let aimX = targetPos.x, aimY = targetPos.y, aimZ = targetPos.z;
        for (let iter = 0; iter < 8; iter++) {
            const dx = aimX - myPos.x, dy = aimY - myPos.y, dz = aimZ - myPos.z;
            const len = Math.hypot(dx, dy, dz);
            if (len < 0.1) break;
            let ax = myPos.x, ay = myPos.y, az = myPos.z;
            let avx = dx/len*spd, avy = dy/len*spd, avz = dz/len*spd;
            let tof = 0;
            for (let s = 0; s < 500 && tof < 10; s++) {
                ax += avx*SUB_STEP; ay += avy*SUB_STEP; az += avz*SUB_STEP;
                avy += GRAVITY*SUB_STEP; tof += SUB_STEP;
                if (Math.hypot(ax - aimX, az - aimZ) < 0.5) break;
            }
            aimX = targetPos.x + targetVel.x * tof;
            aimY = targetPos.y + targetVel.y * tof + 0.55;
            aimZ = targetPos.z + targetVel.z * tof;
        }
        return { aimX, aimY, aimZ };
    }

    function initFovOverlay() {
        if (fovCanvas) return;
        fovCanvas = document.createElement('canvas');
        fovCanvas.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:999998';
        document.body.appendChild(fovCanvas);
        fovCtx = fovCanvas.getContext('2d');
        const resize = () => { fovCanvas.width = innerWidth; fovCanvas.height = innerHeight; };
        resize(); window.addEventListener('resize', resize);
        setInterval(() => {
            fovCtx.clearRect(0, 0, fovCanvas.width, fovCanvas.height);
            if (!isShiftDown) return;
            const W = fovCanvas.width, H = fovCanvas.height, cx = W/2, cy = H/2;
            const halfFov = (getGameFov() * Math.PI / 180) / 2;
            const coneR   = aimbotFov * Math.PI / 180;
            const r = Math.min((H/2) * Math.tan(coneR) / Math.tan(halfFov), W/2 - 4);
            fovCtx.beginPath(); fovCtx.arc(cx, cy, r, 0, Math.PI*2);
            fovCtx.strokeStyle = aimbotActive ? 'rgba(255,80,80,0.9)' : 'rgba(80,200,80,0.6)';
            fovCtx.lineWidth   = aimbotActive ? 2 : 1.5;
            fovCtx.setLineDash(aimbotActive ? [] : [5, 4]);
            fovCtx.stroke(); fovCtx.setLineDash([]);
            fovCtx.beginPath(); fovCtx.arc(cx, cy, 2.5, 0, Math.PI*2);
            fovCtx.fillStyle = aimbotActive ? '#ff5050' : 'rgba(80,200,80,0.8)';
            fovCtx.fill();
        }, 0);
    }

    // ── Function.prototype.bind hook to grab game main + rebuild ESP ─
    const _origBind   = Function.prototype.bind;
    let _aimbotInited = false;
    let _lastGameMain = null;
    Function.prototype.bind = function () {
        if (arguments?.[0]?.cam) {
            const gm = arguments[0];
            window._nmGameMain = gm;
            if (gm !== _lastGameMain) {
                _lastGameMain = gm;
                _aimbotInited = false;
                espCanvas = null;
                espCtx    = null;
            }
            if (!_aimbotInited) {
                _aimbotInited = true;
                setTimeout(initAimbot, 300);
            }
        }
        return _origBind.apply(this, arguments);
    };

    function initAimbot() {
        initFovOverlay();
        initEsp();
        let targetHistory = new Map();
        setInterval(() => {
            aimbotActive = false;
            const me = getPlayer();
            if (!me) return;
            const myPos = me.getCamPos?.();
            if (!myPos) return;
            getEnemies(me).forEach(p => {
                const pp = p.getCamPos?.();
                if (!pp) return;
                const prev = targetHistory.get(p.id);
                const now  = Date.now();
                const vel  = prev
                    ? { x: (pp.x-prev.pos.x)/Math.max((now-prev.t)/1000,0.001), y: (pp.y-prev.pos.y)/Math.max((now-prev.t)/1000,0.001), z: (pp.z-prev.pos.z)/Math.max((now-prev.t)/1000,0.001) }
                    : { x:0, y:0, z:0 };
                const rb = p.rigidBody;
                targetHistory.set(p.id, {
                    pos: { ...pp }, t: now,
                    vel: { x: vel.x*0.4+(rb?.velocity?.x??0)*0.6, y: vel.y*0.4+(rb?.velocity?.y??0)*0.6, z: vel.z*0.4+(rb?.velocity?.z??0)*0.6 }
                });
            });
            if (!isShiftDown) return;
            let best = null, bestAngle = aimbotFov;
            getEnemies(me).forEach(p => {
                if (p.dead) return;
                const pp = p.getCamPos?.();
                if (!pp) return;
                const dx = pp.x-myPos.x, dy = pp.y-myPos.y, dz = pp.z-myPos.z;
                const angle = lookAngleTo(me.lookRot, dx, dy, dz);
                if (angle >= bestAngle) return;
                if (!hasLOS(myPos, pp)) return;
                bestAngle = angle; best = p;
            });
            if (!best) return;
            aimbotActive = true;
            const cur  = best.getCamPos?.();
            if (!cur) return;
            const hist = targetHistory.get(best.id);
            const vel  = hist?.vel ?? { x:0,y:0,z:0 };
            const charge = me.bowWeapon?.fireAmount01 ?? 1;
            const { aimX, aimY, aimZ } = predictImpactTime(myPos, cur, vel, charge);
            const px = aimX-myPos.x, py = aimY-myPos.y, pz = aimZ-myPos.z;
            const targetPitch = Math.atan2(py, Math.hypot(px, pz));
            const targetYaw   = Math.atan2(px, pz) + Math.PI;
            const lr = 0.4;
            let dPitch = targetPitch - me.lookRot.y, dYaw = targetYaw - me.lookRot.x;
            while (dPitch >  Math.PI) dPitch -= Math.PI*2;
            while (dPitch < -Math.PI) dPitch += Math.PI*2;
            while (dYaw   >  Math.PI) dYaw   -= Math.PI*2;
            while (dYaw   < -Math.PI) dYaw   += Math.PI*2;
            me.lookRot.y += dPitch * lr;
            me.lookRot.x += dYaw   * lr;
        }, 16);
    }

    // ── 3D ARROW ARC ─────────────────────────────────────
    let arcSceneLine = null, arcScene = null, arcTHREE = null;

    function grabThree() {
        if (arcTHREE) return true;
        try {
            const main = getMain();
            if (!main) return false;
            let scene = null, node = main?.cam?.cam;
            while (node) {
                if (node.isScene || node.type === 'Scene') { scene = node; break; }
                node = node.parent;
            }
            if (!scene) scene = main?.scene ?? main?.threeScene ?? main?.renderer?.scene;
            if (!scene) return false;
            scene.traverse(obj => {
                if (arcTHREE) return;
                if ((obj.isMesh || obj.isLine || obj.isPoints) && obj.geometry?.attributes?.position) {
                    arcTHREE = { BG: obj.geometry.constructor, F32: obj.geometry.attributes.position.constructor, scene };
                }
            });
            return !!arcTHREE;
        } catch { return false; }
    }

    function buildArcLine() {
        if (arcSceneLine || !arcTHREE) return;
        try {
            const { scene } = arcTHREE;
            const N   = 500;
            const geo = new arcTHREE.BG();
            const pos = new Float32Array(N * 3);
            geo.setAttribute('position', new arcTHREE.F32(pos, 3));
            geo.setDrawRange(0, 0);
            let mat;
            if (window.THREE?.LineBasicMaterial) {
                mat = new window.THREE.LineBasicMaterial({ color:0xffdd3c, depthTest:false, depthWrite:false, transparent:true, opacity:0.85 });
            } else {
                scene.traverse(obj => {
                    if (mat) return;
                    if (obj.material) {
                        try {
                            mat = obj.material.clone?.();
                            if (mat) { mat.color?.setHex?.(0xffdd3c); mat.depthTest=false; mat.depthWrite=false; mat.transparent=true; mat.opacity=0.85; mat.needsUpdate=true; }
                        } catch {}
                    }
                });
            }
            if (!mat) { console.warn('[arc] no material found'); return; }
            let LineCtor = window.THREE?.Line;
            if (!LineCtor) { scene.traverse(obj => { if (LineCtor) return; if (obj.isLine) LineCtor = obj.constructor; }); }
            if (!LineCtor) { console.warn('[arc] no Line constructor'); return; }
            arcSceneLine = new LineCtor(geo, mat);
            arcSceneLine.frustumCulled = false;
            arcSceneLine.renderOrder   = 999;
            scene.add(arcSceneLine);
            console.log('[arc] line built ✓');
        } catch(e) { console.warn('[arc] build error:', e); }
    }

    function updateArcLine() {
        if (!mods.arrowArc) {
            if (arcSceneLine) arcSceneLine.geometry.setDrawRange(0, 0);
            return;
        }
        if (!arcTHREE) { grabThree(); return; }
        if (!arcSceneLine) { buildArcLine(); if (!arcSceneLine) return; }
        const me = getPlayer();
        if (!me) { arcSceneLine.geometry.setDrawRange(0, 0); return; }
        const myPos = me.getCamPos?.();
        if (!myPos) { arcSceneLine.geometry.setDrawRange(0, 0); return; }
        const bw     = me.bowWeapon;
        const charge = bw?.fireAmount01 ?? 1;
        const spd    = ARROW_SPD * (0.4 + charge * 0.6);
        const yaw    = me.lookRot.x - Math.PI, pitch = me.lookRot.y, cosP = Math.cos(pitch);
        let avx = Math.sin(yaw)*cosP*spd, avy = Math.sin(pitch)*spd, avz = Math.cos(yaw)*cosP*spd;
        let ax = myPos.x, ay = myPos.y, az = myPos.z;
        const posArr = arcSceneLine.geometry.attributes.position.array;
        const maxPts = posArr.length / 3;
        let count = 0;
        for (let s = 0; s < 2000 && count < maxPts; s++) {
            ax += avx*SUB_STEP; ay += avy*SUB_STEP; az += avz*SUB_STEP;
            avy += GRAVITY*SUB_STEP;
            posArr[count*3] = ax; posArr[count*3+1] = ay; posArr[count*3+2] = az;
            count++;
            if (ay < myPos.y - 200 && avy < -5) break;
        }
        arcSceneLine.geometry.attributes.position.needsUpdate = true;
        arcSceneLine.geometry.setDrawRange(0, count);
        arcSceneLine.geometry.computeBoundingSphere();
    }

    // ── ESP ───────────────────────────────────────────────
    function initEsp() {
        if (espCanvas) return;
        if (!document.body) { setTimeout(initEsp, 200); return; }
        espCanvas = document.createElement('canvas');
        espCanvas.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:999997';
        document.body.appendChild(espCanvas);
        espCtx = espCanvas.getContext('2d');
        const r = () => { espCanvas.width = innerWidth; espCanvas.height = innerHeight; };
        r(); window.addEventListener('resize', r);
        setInterval(drawEsp, 0);
    }

    function w2s(world) {
        const cam = getMain()?.cam?.cam;
        if (!cam) return null;
        try {
            const iv = cam.matrixWorldInverse?.elements, pm = cam.projectionMatrix?.elements;
            if (!iv || !pm) return null;
            const wx = world.x, wy = world.y, wz = world.z;
            const vx = iv[0]*wx+iv[4]*wy+iv[8]*wz+iv[12];
            const vy = iv[1]*wx+iv[5]*wy+iv[9]*wz+iv[13];
            const vz = iv[2]*wx+iv[6]*wy+iv[10]*wz+iv[14];
            const cx = pm[0]*vx+pm[4]*vy+pm[8]*vz+pm[12];
            const cy = pm[1]*vx+pm[5]*vy+pm[9]*vz+pm[13];
            const cw = pm[3]*vx+pm[7]*vy+pm[11]*vz+pm[15];
            if (cw <= 0) return null;
            return { x: (cx/cw*0.5+0.5)*espCanvas.width, y: (-cy/cw*0.5+0.5)*espCanvas.height };
        } catch { return null; }
    }

    const EC = {
        enemy: { box:'#ff4040', snap:'#ff2222', name:'#ffaaaa' },
        ally:  { box:'#4488ff', snap:'#2266ff', name:'#aaccff' },
        flag:  '#ffdd00', arrow: '#ff9900',
    };

    function drawEsp() {
        if (!espCtx) return;
        if (!getMain()?.cam?.cam) return;
        espCtx.clearRect(0, 0, espCanvas.width, espCanvas.height);
        const anyOn = mods.esp || mods.healthBars || mods.snapLines || mods.flagEsp ||
                      mods.arrowEsp || mods.teamIndicator || mods.skeletonLines || mods.offscreenArrows;
        if (!anyOn) return;
        const me = getPlayer();
        if (!me) return;
        const myPos = me.getCamPos?.() ?? me.pos;
        if (!myPos) return;
        const W = espCanvas.width, H = espCanvas.height;

        getAllOtherPlayers(me).forEach(p => {
            if (p.dead) return;
            const pos = p.pos ?? p.rigidBody?.pos;
            if (!pos) return;
            const isEnemy = p.teamId !== me.teamId;
            const C = isEnemy ? EC.enemy : EC.ally;
            const dist    = Math.hypot(pos.x-myPos.x, pos.y-myPos.y, pos.z-myPos.z);
            const headPt  = w2s({ x:pos.x, y:pos.y+1.9, z:pos.z });
            const feetPt  = w2s({ x:pos.x, y:pos.y-0.3, z:pos.z });
            const centPt  = w2s({ x:pos.x, y:pos.y+0.9, z:pos.z });

            if (mods.esp && headPt && feetPt) {
                const bH = Math.abs(feetPt.y-headPt.y), bW = bH*0.45, bX = headPt.x-bW/2;
                espCtx.strokeStyle = C.box; espCtx.lineWidth = 1.5;
                espCtx.strokeRect(bX, headPt.y, bW, bH);
                const tl = 4;
                espCtx.strokeStyle = '#fff8'; espCtx.lineWidth = 1;
                [[bX,headPt.y,1,1],[bX+bW,headPt.y,-1,1],[bX,headPt.y+bH,1,-1],[bX+bW,headPt.y+bH,-1,-1]].forEach(([x,y,sx,sy]) => {
                    espCtx.beginPath(); espCtx.moveTo(x,y); espCtx.lineTo(x+sx*tl,y); espCtx.moveTo(x,y); espCtx.lineTo(x,y+sy*tl); espCtx.stroke();
                });
                if (centPt) {
                    espCtx.font = 'bold 10px Courier New'; espCtx.fillStyle = C.name; espCtx.textAlign = 'center';
                    espCtx.shadowColor = '#000'; espCtx.shadowBlur = 3;
                    espCtx.fillText(`${Math.round(dist)}m`, centPt.x, headPt.y-5);
                    if (!hasLOS(myPos, { x:pos.x, y:pos.y+0.9, z:pos.z })) {
                        espCtx.font = '8px Courier New'; espCtx.fillStyle = '#ff994488';
                        espCtx.fillText('[wall]', centPt.x, headPt.y-14);
                    }
                    espCtx.shadowBlur = 0;
                }
                if (p.holdingFlag) {
                    espCtx.shadowColor = '#ffdd00'; espCtx.shadowBlur = 14;
                    espCtx.strokeStyle = '#ffdd00'; espCtx.lineWidth = 2.5;
                    espCtx.strokeRect(bX-3, headPt.y-3, bW+6, bH+6);
                    espCtx.shadowBlur = 0;
                    espCtx.font = 'bold 10px Courier New'; espCtx.fillStyle = '#ffdd00'; espCtx.textAlign = 'center';
                    espCtx.fillText('🚩 FLAG', headPt.x, headPt.y-16);
                }
            }
            if (mods.healthBars && headPt && feetPt) {
                const bH = Math.abs(feetPt.y-headPt.y), bW = Math.max(bH*0.45, 20);
                const barX = headPt.x-bW/2-7;
                const hp = p.health ?? 1;
                const hpC = hp>0.6 ? '#44ff44' : hp>0.3 ? '#ffaa44' : '#ff4444';
                espCtx.fillStyle = '#000a'; espCtx.fillRect(barX-1, headPt.y-1, 4, bH+2);
                espCtx.fillStyle = '#333';  espCtx.fillRect(barX, headPt.y, 2, bH);
                espCtx.fillStyle = hpC;     espCtx.fillRect(barX, headPt.y+bH*(1-hp), 2, bH*hp);
            }
            if (mods.teamIndicator && centPt) {
                espCtx.font = 'bold 11px Courier New'; espCtx.textAlign = 'center';
                espCtx.fillStyle = isEnemy ? '#ff4040' : '#4488ff';
                espCtx.fillText(isEnemy ? 'E' : 'T', centPt.x-20, centPt.y);
            }
            if (mods.skeletonLines && headPt && feetPt && centPt) {
                espCtx.beginPath(); espCtx.moveTo(headPt.x, headPt.y);
                espCtx.lineTo(centPt.x, centPt.y); espCtx.lineTo(feetPt.x, feetPt.y);
                espCtx.strokeStyle = C.box+'88'; espCtx.lineWidth = 1; espCtx.stroke();
                const sw = Math.abs(feetPt.y-headPt.y)*0.22;
                espCtx.beginPath(); espCtx.moveTo(centPt.x-sw, centPt.y-5);
                espCtx.lineTo(centPt.x+sw, centPt.y-5); espCtx.stroke();
            }
            if (mods.snapLines && feetPt) {
                espCtx.beginPath(); espCtx.moveTo(W/2, H);
                espCtx.lineTo(feetPt.x, feetPt.y);
                espCtx.strokeStyle = C.snap+'88'; espCtx.lineWidth = 1; espCtx.stroke();
            }
        });

        if (mods.flagEsp) {
            const game = getGame();
            (game?.flags ?? []).forEach(flag => {
                const fp = flag.position ?? flag.pos;
                if (!fp) return;
                const sc = w2s(fp);
                if (!sc) return;
                espCtx.beginPath(); espCtx.arc(sc.x, sc.y, 6, 0, Math.PI*2);
                espCtx.fillStyle = EC.flag+'cc'; espCtx.fill();
                espCtx.strokeStyle = EC.flag; espCtx.lineWidth = 1.5; espCtx.stroke();
                espCtx.font = 'bold 10px Courier New'; espCtx.fillStyle = EC.flag; espCtx.textAlign = 'center';
                espCtx.fillText('FLAG', sc.x, sc.y-10);
            });
        }

        if (mods.arrowEsp) {
            const game = getGame(), mgr = game?.arrowManager;
            if (mgr?.arrows) {
                for (const [sid, amap] of mgr.arrows) {
                    const shooter = game.players?.get?.(sid);
                    if (!shooter || shooter.teamId === me.teamId) continue;
                    for (const arrow of amap.values()) {
                        if (arrow.consumed || arrow.didHitPlayer) continue;
                        const ap = arrow.obj?.position, ld = arrow.lookDirection;
                        if (!ap) continue;
                        const sc = w2s(ap);
                        if (!sc) continue;
                        espCtx.beginPath(); espCtx.arc(sc.x, sc.y, 4, 0, Math.PI*2);
                        espCtx.fillStyle = '#ff9900cc'; espCtx.fill();
                        if (ld) {
                            const tip = w2s({ x:ap.x+ld.x*2, y:ap.y+ld.y*2, z:ap.z+ld.z*2 });
                            if (tip) {
                                espCtx.beginPath(); espCtx.moveTo(sc.x, sc.y); espCtx.lineTo(tip.x, tip.y);
                                espCtx.strokeStyle = '#ff9900'; espCtx.lineWidth = 2; espCtx.stroke();
                            }
                            const toMe = { x:myPos.x-ap.x, y:myPos.y-ap.y, z:myPos.z-ap.z };
                            const tl   = Math.hypot(toMe.x, toMe.y, toMe.z);
                            if (tl > 0 && (ld.x*toMe.x+ld.y*toMe.y+ld.z*toMe.z)/tl > 0.7 && tl < 15) {
                                espCtx.font = 'bold 10px Courier New'; espCtx.fillStyle = '#ff4400';
                                espCtx.textAlign = 'center';
                                espCtx.fillText(`⚠ ${Math.round(tl)}m`, sc.x, sc.y-10);
                            }
                        }
                    }
                }
            }
        }

        if (mods.offscreenArrows) {
            const game = getGame(), mgr = game?.arrowManager;
            if (mgr?.arrows) {
                for (const [sid, amap] of mgr.arrows) {
                    const shooter = game.players?.get?.(sid);
                    if (!shooter || shooter.teamId === me.teamId) continue;
                    for (const arrow of amap.values()) {
                        if (arrow.consumed) continue;
                        const ap = arrow.obj?.position;
                        if (!ap) continue;
                        const sc = w2s(ap);
                        if (sc && sc.x>0 && sc.x<W && sc.y>0 && sc.y<H) continue;
                        const dx = ap.x-myPos.x, dz = ap.z-myPos.z;
                        const ang = Math.atan2(dx, dz);
                        const mg = 32;
                        const ex = W/2+Math.sin(ang)*(W/2-mg), ey = H/2-Math.cos(ang)*(H/2-mg);
                        espCtx.save();
                        espCtx.translate(Math.max(mg, Math.min(W-mg,ex)), Math.max(mg, Math.min(H-mg,ey)));
                        espCtx.rotate(ang);
                        espCtx.beginPath(); espCtx.moveTo(0,-10); espCtx.lineTo(6,6); espCtx.lineTo(-6,6); espCtx.closePath();
                        espCtx.fillStyle = '#ff9900cc'; espCtx.fill();
                        espCtx.restore();
                    }
                }
            }
        }
    }

    // ── MAIN LOOP ─────────────────────────────────────────
    function startMods() {
        const grabInterval = setInterval(() => {
            if (grabThree()) { console.log('[arc] THREE grabbed ✓'); clearInterval(grabInterval); }
            else { console.log('[arc] waiting for scene...'); }
        }, 1000);

        setInterval(() => {
            const p = getPlayer();
            if (!p) return;
            const rb = p.rigidBody;
            if (mods.speed) { p.walkSpeed = V.walkSpeed; p.flagWalkSpeed = V.flagWalkSpeed; p.airWalkSpeedMultiplier = 0.75; }
            if (mods.highjump)    p.jumpForce = V.jumpForce;
            if (mods.noclip && rb) tickNoclip(p);
            if (mods.fly    && rb) tickFly(p);
            if (mods.nofriction && rb?.velocity) { rb.isOnSlipperyCollider = true; rb.velocity.x *= V.frictionBoost; rb.velocity.z *= V.frictionBoost; }
            if (mods.slowmo) applySlowMo(true);
            if (mods.lowgravity && spaceHeld && rb?.velocity) rb.velocity.y += V.gravLift;
            if (mods.infjump)       tickInfJump(p);
            if (mods.waterWalk)     tickWaterWalk(p);
            if (mods.superbig  && p.obj) p.obj.scale.set(V.playerBig,   V.playerBig,   V.playerBig);
            if (mods.supersmall && p.obj) p.obj.scale.set(V.playerSmall, V.playerSmall, V.playerSmall);
            if (mods.alwayssprint && rb) { rb.airFrictionModifier = 0.3; p.airWalkSpeedMultiplier = 0.8; }
            if (mods.gravFlip)      tickGravFlip(p);
            if (mods.flagburst && p.holdingFlag) { p.walkSpeed = V.flagBurstSpeed; p.flagWalkSpeed = V.flagBurstSpeed; }
            if (mods.fastreload)    tickFastReload(p);
            if (mods.fullcharge && p.bowWeapon?.fireAmount01 !== undefined) p.bowWeapon.fireAmount01 = 1;
            if (mods.ghostmode)     tickGhostMode(p);
            if (mods.antikick && p.pos) p.noSentDataChangeUpdateCount = 0;
            if (mods.multiShot)     tickMultiShot(p);
            if (mods.shieldBurst)   tickShieldBurst(p);
            if (mods.stunTrail)     tickStunTrail(p);
            if (mods.chargeSnipe)   tickChargeSnipe(p);
            updateArcLine();
            if (mods.spectating)    tickSpectate(p);
            if (tpLerping)          tickTeleportLerp(p);
            if (mods.instantFlag) {
                const game = getGame();
                if (game?.flags) {
                    game.flags.forEach(flag => {
                        if (flag.returnProgress  !== undefined) flag.returnProgress  = 9999;
                        if (flag.captureProgress !== undefined) flag.captureProgress = 9999;
                        if (flag.scoringProgress !== undefined) flag.scoringProgress = 9999;
                    });
                }
            }
            lastHealth = p.health;
        }, 16);

        buildUI();
    }

    // ── UI ────────────────────────────────────────────────
    const CSS = `
        #nmRoot * { box-sizing:border-box; }
        #nmRoot { position:fixed; top:10px; right:10px; z-index:999999; width:270px;
            font-family:'Courier New',monospace; font-size:11px; color:#ccc;
            background:#111; border:1px solid #2a2a2a;
            box-shadow:0 4px 28px rgba(0,0,0,0.95); user-select:none; }
        #nmHeader { padding:8px 12px; cursor:move; background:#181818;
            border-bottom:1px solid #222; display:flex; justify-content:space-between; align-items:center; }
        .nm-title { color:#88ff88; font-weight:bold; letter-spacing:1px; font-size:12px; }
        #nmContent { padding:8px; overflow-y:auto; max-height:600px; }
        .nm-section { font-size:9px; color:#444; letter-spacing:1.5px; text-transform:uppercase;
            padding:7px 4px 3px; border-top:1px solid #1c1c1c; margin-top:3px; }
        .nm-section:first-child { border-top:none; margin-top:0; }
        .nm-mod { display:flex; align-items:center; gap:8px; padding:5px 8px; cursor:pointer;
            border:1px solid #1e1e1e; background:#141414; font-size:10px; margin-bottom:2px; }
        .nm-mod:hover { background:#1c1c1c; }
        .nm-mod.on { border-color:#2d4a2d; background:#111f11; }
        .nm-key { width:14px; text-align:center; color:#444; font-size:9px; }
        .nm-lbl { flex:1; }
        .nm-st  { font-size:9px; color:#333; }
        .nm-mod.on .nm-st { color:#66cc66; }
        .nm-btn { width:100%; padding:5px 8px; background:#141414; border:1px solid #1e1e1e;
            color:#888; cursor:pointer; font-family:'Courier New',monospace; font-size:10px;
            text-align:left; margin-bottom:2px; }
        .nm-btn:hover { background:#1c1c1c; color:#bbb; }
        .nm-btn.g { border-color:#2d4a2d; color:#88ff88; }
        .nm-btn.r { border-color:#4a2020; color:#cc5555; }
        #nmStatus { margin-top:6px; padding:5px 8px; font-size:9px;
            background:#0c0c0c; border:1px solid #1a1a1a; color:#555;
            min-height:22px; word-break:break-all; }
        .nm-fov-row { display:flex; align-items:center; gap:6px; padding:4px 8px; margin-bottom:2px; }
        .nm-fov-row label { font-size:9px; color:#444; flex:1; }
        .nm-fov-row input { flex:2; cursor:pointer; accent-color:#66cc66; }
        .nm-fov-row span  { font-size:9px; color:#777; width:32px; text-align:right; }
        .nm-info { font-size:9px; color:#444; padding:2px 4px; }
        .nm-spec-row { display:flex; gap:4px; margin-bottom:2px; }
        .nm-spec-row .nm-btn { flex:1; margin-bottom:0; text-align:center; }
        .nm-noclip-row { display:flex; gap:4px; margin-bottom:4px; }
        .nm-noclip-row button { flex:1; padding:3px; background:#141414; border:1px solid #222;
            color:#888; cursor:pointer; font-family:'Courier New',monospace; font-size:9px; }
        .nm-noclip-row button.sel { border-color:#4a8a4a; color:#88ff88; }
    `;

    const MOD_DEFS = [
        ['nm_speed',      'P',   'Speed ×2',                'speed',          T.speed,          'Movement'],
        ['nm_jump',       'J',   'High Jump',               'highjump',       T.highjump,       ''],
        ['nm_noclip',     'N',   'Noclip (walls only)',     'noclip',         T.noclip,         ''],
        ['nm_fly',        'F',   'Fly  SPC↑  CTRL↓',       'fly',            T.fly,            ''],
        ['nm_nofriction', '·',   'No Friction',             'nofriction',     T.nofriction,     ''],
        ['nm_lowgrav',    '·',   'Low Grav [hold SPC]',     'lowgravity',     T.lowgravity,     ''],
        ['nm_infjump',    '·',   'Infinite Jump',           'infjump',        T.infjump,        ''],
        ['nm_superbig',   '·',   'Super Size +2.0',         'superbig',       T.superbig,       ''],
        ['nm_supersmall', '·',   'Super Small -2.0',        'supersmall',     T.supersmall,     ''],
        ['nm_sprint',     '·',   'Air Boosts',              'alwayssprint',   T.alwayssprint,   ''],
        ['nm_blink',      'Alt', 'Blink Dash [Alt]',        'blink',          T.blink,          ''],
        ['nm_slide',      'C',   'Slide Boost [C]',         'slideBoost',     T.slideBoost,     ''],
        ['nm_gravflip',   '·',   'Gravity Flip',            'gravFlip',       T.gravFlip,       ''],
        ['nm_waterwalk',  '·',   'Walk on Water',           'waterWalk',      T.waterWalk,      ''],
        ['nm_autoclick',  'K',   'AutoClick',               'autoclick',      T.autoclick,      'Combat'],
        ['nm_fastreload', '·',   'Fast Reload',             'fastreload',     T.fastreload,     ''],
        ['nm_fullcharge', '·',   'Full Charge Bow',         'fullcharge',     T.fullcharge,     ''],
        ['nm_killaura',   'L',   'Kill Aura',               'killaura',       T.killaura,       ''],
        ['nm_ghostmode',  '·',   'Ghost Mode (dmg→dodge)',  'ghostmode',      T.ghostmode,      ''],
        ['nm_flagburst',  '·',   'Flag Burst Speed',        'flagburst',      T.flagburst,      ''],
        ['nm_antikick',   '·',   'Anti-Kick',               'antikick',       T.antikick,       ''],
        ['nm_slowmo',     '·',   'Slow Motion',             'slowmo',         T.slowmo,         ''],
        ['nm_autoassist', 'R',   'Auto Assist [R]',         'autoAssist',     T.autoAssist,     ''],
        ['nm_shield',     '·',   'Shield Burst (counter×3)','shieldBurst',    T.shieldBurst,    ''],
        ['nm_multishot',  '·',   'Smart Multi-Shot (1–3)',  'multiShot',      T.multiShot,      ''],
        ['nm_stun',       '·',   'Stun Trail',              'stunTrail',      T.stunTrail,      ''],
        ['nm_instflag',   '·',   'Instant Flag Capture',    'instantFlag',    T.instantFlag,    ''],
        ['nm_autoflag',   '·',   'Auto Flag Run (loop)',    'autoFlag',       T.autoFlag,       'Combat'],
        ['nm_bodyguard',  '·',   'Bodyguard (dodge+counter)','bodyguard',     T.bodyguard,      ''],
        ['nm_chargeSnipe','·',   'Charge Snipe (auto-fire)','chargeSnipe',    T.chargeSnipe,    ''],
        ['nm_esp',        'E',   'ESP (boxes + dist)',      'esp',            T.esp,            'Visual'],
        ['nm_healthbars', '·',   'Health Bars',             'healthBars',     T.healthBars,     ''],
        ['nm_snaplines',  '·',   'Snap Lines (tracers)',    'snapLines',      T.snapLines,      ''],
        ['nm_flagesp',    '·',   'Flag ESP',                'flagEsp',        T.flagEsp,        ''],
        ['nm_arrowesp',   '·',   'Enemy Arrow ESP',         'arrowEsp',       T.arrowEsp,       ''],
        ['nm_arrowarc',   'O',   'Arrow Arc (always-on)',   'arrowArc',       T.arrowArc,       ''],
        ['nm_teamind',    '·',   'Team Indicator (T/E)',    'teamIndicator',  T.teamIndicator,  ''],
        ['nm_skeleton',   '·',   'Skeleton Lines',          'skeletonLines',  T.skeletonLines,  ''],
        ['nm_offscreen',  '·',   'Off-Screen Arrow Alerts', 'offscreenArrows',T.offscreenArrows,''],
        ['nm_cosmetic',   '·',   'Cosmetic Color Cycle',    'cosmeticCycle',  T.cosmeticCycle,  'Cosmetic'],
    ];

    function buildUI() {
        if (document.getElementById('nmRoot')) return;
        const style = document.createElement('style');
        style.textContent = CSS;
        document.head.appendChild(style);

        const root = document.createElement('div');
        root.id = 'nmRoot';
        document.body.appendChild(root);

        root.innerHTML = `
            <div id="nmHeader">
                <span class="nm-title">🏹 NarrowMods v13.0</span>
                <span id="nmArrow" style="color:#444;cursor:pointer">▼</span>
            </div>
            <div id="nmContent" style="display:none">
                <div class="nm-info">Aimbot: hold <b style="color:#aaa">Shift</b></div>
                <div class="nm-section">Aimbot FOV</div>
                <div class="nm-fov-row">
                    <label>FOV</label>
                    <input id="nmFovSlider" type="range" min="5" max="180" value="30" step="5"/>
                    <span id="nmFovVal">90°</span>
                </div>
                <div class="nm-section">Noclip Method</div>
                <div class="nm-info" style="margin-bottom:4px">If noclip goes through floor, switch method</div>
                <div class="nm-noclip-row">
                    <button id="nmNm1" class="sel">Method 1</button>
                    <button id="nmNm2">Method 2</button>
                    <button id="nmNm3">Method 3</button>
                </div>
                <div id="nmModList"></div>
                <div class="nm-section">Teleport</div>
                <div id="nmTPPanel"></div>
                <div class="nm-section" style="margin-top:4px">Teleport to Flag</div>
                <div style="display:flex;gap:4px;margin-bottom:4px">
                    <button class="nm-btn" id="nmTpFlag0">🚩 Flag 1</button>
                    <button class="nm-btn" id="nmTpFlag1">🚩 Flag 2</button>
                </div>
                <div class="nm-section">Teleport to Player</div>
                <div id="nmTPPlayerList" class="nm-info">—</div>
                <button class="nm-btn r" id="nmTpStopFollow" style="display:none">✕ Stop Following</button>
                <div class="nm-section">Spectate</div>
                <div class="nm-spec-row">
                    <button class="nm-btn" id="nmSpecPrev">◀ Prev</button>
                    <button class="nm-btn" id="nmSpecNext">Next ▶</button>
                    <button class="nm-btn r" id="nmSpecStop">Stop</button>
                </div>
                <div id="nmSpecInfo" class="nm-info">Not spectating</div>
                <div id="nmStatus">Ready</div>
            </div>
        `;

        root.querySelector('#nmArrow').addEventListener('click', e => {
            e.stopPropagation();
            menuCollapsed = !menuCollapsed;
            root.querySelector('#nmContent').style.display = menuCollapsed ? 'none' : 'block';
            root.querySelector('#nmArrow').textContent = menuCollapsed ? '▼' : '▲';
        });

        root.querySelector('#nmTpStopFollow').addEventListener('click', () => {
            tpLerping = false; tpTarget = null; tpTargetLive = null;
            mods.noclip = false; cleanupNoclip(); updateUI();
            showStatus('Follow stopped');
            root.querySelector('#nmTpStopFollow').style.display = 'none';
        });

        const sl = root.querySelector('#nmFovSlider'), fl = root.querySelector('#nmFovVal');
        sl.addEventListener('input', () => { aimbotFov = parseInt(sl.value); fl.textContent = aimbotFov + '°'; });

        let activeMethod = NOCLIP_METHOD;
        const nmBtns = [root.querySelector('#nmNm1'), root.querySelector('#nmNm2'), root.querySelector('#nmNm3')];
        nmBtns.forEach((btn, i) => {
            btn.addEventListener('click', () => {
                activeMethod = i + 1;
                window._nmNoclipMethod = activeMethod;
                nmBtns.forEach((b, j) => b.classList.toggle('sel', j === i));
                showStatus(`Noclip → Method ${activeMethod}`);
            });
        });
        window._nmNoclipMethod = NOCLIP_METHOD;

        const modList = root.querySelector('#nmModList');
        let lastSec = null;
        MOD_DEFS.forEach(([id, key, label, , fn, sec]) => {
            if (sec && sec !== lastSec) {
                const h = document.createElement('div'); h.className = 'nm-section'; h.textContent = sec;
                modList.appendChild(h); lastSec = sec;
            }
            const el = document.createElement('div');
            el.className = 'nm-mod'; el.id = id;
            el.innerHTML = `<span class="nm-key">${key}</span><span class="nm-lbl">${label}</span><span class="nm-st" id="${id}-st">OFF</span>`;
            el.addEventListener('click', fn);
            modList.appendChild(el);
        });

        root.querySelector('#nmSpecPrev').addEventListener('click', spectatePrev);
        root.querySelector('#nmSpecNext').addEventListener('click', spectateNext);
        root.querySelector('#nmSpecStop').addEventListener('click', stopSpectate);
        root.querySelector('#nmTpFlag0').addEventListener('click', () => goToFlag(0));
        root.querySelector('#nmTpFlag1').addEventListener('click', () => goToFlag(1));

        renderTPPanel();
        setInterval(renderTPPlayerList, 2000);

        const header = root.querySelector('#nmHeader');
        let dragging = false, dragOffX = 0, dragOffY = 0;
        header.addEventListener('mousedown', e => {
            dragging = true;
            dragOffX = e.clientX - root.getBoundingClientRect().left;
            dragOffY = e.clientY - root.getBoundingClientRect().top;
            e.preventDefault();
        });
        document.addEventListener('mousemove', e => {
            if (!dragging) return;
            root.style.right = 'auto';
            root.style.left  = (e.clientX - dragOffX) + 'px';
            root.style.top   = (e.clientY - dragOffY) + 'px';
        });
        document.addEventListener('mouseup', () => { dragging = false; });
    }

    function renderTPPanel() {
        const panel = document.getElementById('nmTPPanel');
        if (!panel) return;
        panel.innerHTML = '';
        for (let i = 0; i < MAX_TP_SLOTS; i++) {
            const slot = tpSlots[i];
            const wrap = document.createElement('div');
            wrap.style.cssText = 'margin-bottom:8px;border:1px solid #252525;padding:7px 8px;background:#0f0f0f';
            wrap.innerHTML = `
                <div style="font-size:9px;color:#555;letter-spacing:1px;text-transform:uppercase;margin-bottom:6px">
                    Slot ${i+1}${slot ? ' <span style="color:#66cc66">● '+fmt(slot)+'</span>' : ' <span style="color:#333">— empty</span>'}
                </div>
                <div style="display:flex;flex-direction:column;gap:4px">
                    <div style="display:flex;gap:3px;margin-bottom:3px;width:100%">
                        <input data-i="${i}" data-ax="x" placeholder="X" style="flex:1;min-width:0;width:0;background:#141414;border:1px solid #222;color:#aaa;font-size:9px;padding:3px 5px;font-family:'Courier New',monospace;outline:none" value="${slot ? Math.round(slot.x) : ''}"/>
                        <input data-i="${i}" data-ax="y" placeholder="Y" style="flex:1;min-width:0;width:0;background:#141414;border:1px solid #222;color:#aaa;font-size:9px;padding:3px 5px;font-family:'Courier New',monospace;outline:none" value="${slot ? Math.round(slot.y) : ''}"/>
                    </div>
                    <input data-i="${i}" data-ax="z" placeholder="Z" style="width:100%;box-sizing:border-box;background:#141414;border:1px solid #222;color:#aaa;font-size:9px;padding:3px 5px;font-family:'Courier New',monospace;outline:none" value="${slot ? Math.round(slot.z) : ''}"/>
                    <button class="nm-btn" data-i="${i}" data-act="set" style="margin:0;font-size:9px;text-align:center">Set from coords above</button>
                    <button class="nm-btn g" data-i="${i}" data-act="save" style="margin:0;font-size:9px;text-align:center">📍 Save current position</button>
                    <div style="display:flex;gap:3px">
                        <button class="nm-btn" data-i="${i}" data-act="go" style="flex:1;margin:0;font-size:9px;text-align:center"${slot ? '' : ' disabled style="flex:1;margin:0;font-size:9px;text-align:center;opacity:0.4;cursor:default"'}>Go →</button>
                        <button class="nm-btn r" data-i="${i}" data-act="clr" style="margin:0;font-size:9px;padding:4px 10px">✕</button>
                    </div>
                </div>
            `;
            panel.appendChild(wrap);
        }
        panel.querySelectorAll('[data-act]').forEach(btn => {
            btn.addEventListener('click', () => {
                const i = parseInt(btn.dataset.i), act = btn.dataset.act;
                if (act === 'save') { saveTPSlot(i); }
                if (act === 'go')   { goToTPSlot(i); }
                if (act === 'clr')  { tpSlots[i] = null; renderTPPanel(); }
                if (act === 'set') {
                    const inputs = panel.querySelectorAll(`input[data-i="${i}"]`);
                    const vals   = {};
                    inputs.forEach(inp => { vals[inp.dataset.ax] = inp.value; });
                    setTPSlotFromInput(i, vals.x, vals.y, vals.z);
                }
            });
        });
    }

    function renderTPPlayerList() {
        const stopBtn = document.getElementById('nmTpStopFollow');
        if (stopBtn) stopBtn.style.display = tpTargetLive ? 'block' : 'none';
        const el = document.getElementById('nmTPPlayerList');
        if (!el) return;
        const me = getPlayer();
        if (!me) { el.textContent = 'Not in game'; return; }
        const others = getAllOtherPlayers(me).filter(p => !p.dead);
        if (!others.length) { el.textContent = 'No other players'; return; }
        el.innerHTML = '';
        others.forEach((p, idx) => {
            const isEnemy = p.teamId !== me.teamId;
            const name  = p.name ?? p.displayName ?? p.username ?? p.playerName ?? `Player ${idx+1}`;
            const hp    = p.health !== undefined ? ` ${Math.round(p.health*100)}hp` : '';
            const label = `${name} ${isEnemy ? '[E]' : '[T]'}${hp}`;
            const btn   = document.createElement('button');
            btn.className = 'nm-btn';
            btn.style.cssText = `margin-bottom:2px;color:${isEnemy ? '#ff8888' : '#88aaff'}`;
            btn.textContent   = `↗ ${label}`;
            btn.addEventListener('click', () => goToPlayer(p.id));
            el.appendChild(btn);
        });
    }

    function updateModButtons() {
        MOD_DEFS.forEach(([id, , , mod]) => {
            const el = document.getElementById(id), st = document.getElementById(id+'-st');
            if (!el || !st) return;
            el.classList.toggle('on', mods[mod]);
            st.textContent = mods[mod] ? 'ON' : 'OFF';
        });
        const si = document.getElementById('nmSpecInfo');
        if (si) {
            si.textContent = mods.spectating && spectateTarget ? `👁 Player ${spectateIdx+1}/${spectateList.length}` : 'Not spectating';
            si.style.color = mods.spectating ? '#66cc66' : '#444';
        }
    }

    function showStatus(msg) { const el = document.getElementById('nmStatus'); if (el) el.textContent = msg; }
    function updateUI(msg = null) {
        if (msg) { showStatus(msg); }
        else { const a = Object.entries(mods).filter(([,v])=>v).map(([k])=>k); showStatus(a.length ? a.join(' · ') : 'Idle'); }
        updateModButtons();
    }

    // ── HOTKEYS ───────────────────────────────────────────
    document.addEventListener('keydown', e => {
        if (e.code === 'Space') spaceHeld = true;
        if (e.code === 'ControlLeft' || e.code === 'ControlRight') ctrlHeld = true;
        if (e.target.tagName === 'INPUT') return;
        if ((e.code === 'AltLeft' || e.code === 'AltRight') && mods.blink) {
            const p = getPlayer(); if (p) doBlink(p);
        }
        if (e.code === 'KeyC' && mods.slideBoost) { const p = getPlayer(); if (p) doSlide(p); }
        const hk = { 'KeyP':T.speed,'KeyJ':T.highjump,'KeyN':T.noclip,'KeyF':T.fly,'KeyK':T.autoclick,'KeyL':T.killaura,'KeyR':T.autoAssist,'KeyE':T.esp,'KeyO':T.arrowArc };
        if (hk[e.code]) { e.preventDefault(); hk[e.code](); }
    });
    document.addEventListener('keyup', e => {
        if (e.code === 'Space') spaceHeld = false;
        if (e.code === 'ControlLeft' || e.code === 'ControlRight') ctrlHeld = false;
    });
    document.addEventListener('keydown', e => { if (e.key === 'Shift') isShiftDown = true; });
    document.addEventListener('keyup',   e => { if (e.key === 'Shift') isShiftDown = false; });

    function waitForBody() {
        if (document.body) {
            setInterval(() => { if (!document.getElementById('nmRoot')) buildUI(); }, 2000);
        } else { setTimeout(waitForBody, 100); }
    }
    waitForBody();
    setInterval(updateUI, 1000);

})();
