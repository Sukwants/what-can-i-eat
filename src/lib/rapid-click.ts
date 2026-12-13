export interface RapidClickState {
  combo: number;
  lastTs: number;
  windowTs: number[];
  cooldownUntil: number;
}

export function createRapidClickState(): RapidClickState {
  return { combo: 0, lastTs: 0, windowTs: [], cooldownUntil: 0 };
}

/**
 * 0.5s 内算连点；
 * 1s 内超过 15 次（>15 cps）触发黑屏限流；
 * 连点达到 500 次后关闭连点并冷却 10s。
 */
export function recordRapidClick(
  state: RapidClickState,
  now = Date.now()
): { rateLimited: boolean; cooledDown: boolean; combo: number; cooldownUntil: number } {
  if (now < state.cooldownUntil) {
    return {
      rateLimited: false,
      cooledDown: true,
      combo: 0,
      cooldownUntil: state.cooldownUntil,
    };
  }

  state.windowTs = state.windowTs.filter((t) => now - t <= 1000);
  state.windowTs.push(now);
  if (state.windowTs.length > 15) {
    state.combo = 0;
    state.lastTs = 0;
    state.windowTs = [];
    return {
      rateLimited: true,
      cooledDown: false,
      combo: 0,
      cooldownUntil: state.cooldownUntil,
    };
  }

  const nextCombo = now - state.lastTs <= 500 ? state.combo + 1 : 1;
  state.combo = nextCombo;
  state.lastTs = now;

  if (nextCombo >= 500) {
    state.cooldownUntil = now + 10_000;
    state.combo = 0;
    state.lastTs = 0;
    state.windowTs = [];
    return {
      rateLimited: false,
      cooledDown: true,
      combo: nextCombo,
      cooldownUntil: state.cooldownUntil,
    };
  }

  return {
    rateLimited: false,
    cooledDown: false,
    combo: nextCombo,
    cooldownUntil: 0,
  };
}
