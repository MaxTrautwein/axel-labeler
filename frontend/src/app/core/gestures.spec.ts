import { PointerTracker, classifySwipe, swipeHint } from './gestures';

describe('classifySwipe', () => {
  const W = 400;
  const H = 800;

  it('needs the distance in one dominant direction', () => {
    // horizontal: max(80, 0.3 × 400) = 120 px; vertical: max(80, 0.2 × 800) = 160 px
    expect(classifySwipe(130, 10, 0, 0, W, H)).toBe('right');
    expect(classifySwipe(-130, -10, 0, 0, W, H)).toBe('left');
    expect(classifySwipe(110, 0, 0, 0, W, H)).toBeNull();
    expect(classifySwipe(0, -170, 0, 0, W, H)).toBe('up');
    expect(classifySwipe(0, 170, 0, 0, W, H)).toBe('down');
    expect(classifySwipe(0, 150, 0, 0, W, H)).toBeNull();
    // a small area: at least 80 px
    expect(classifySwipe(70, 0, 0, 0, 100, 100)).toBeNull();
    expect(classifySwipe(85, 0, 0, 0, 100, 100)).toBe('right');
  });

  it('takes a fast flick in the same direction', () => {
    expect(classifySwipe(50, 0, 0.8, 0, W, H)).toBe('right');
    expect(classifySwipe(50, 0, 0.4, 0, W, H)).toBeNull();
    expect(classifySwipe(30, 0, 2, 0, W, H)).toBeNull();
    expect(classifySwipe(50, 0, -0.8, 0, W, H)).toBeNull();
    expect(classifySwipe(0, -50, 0, -1, W, H)).toBe('up');
  });

  it('ignores diagonals and no movement', () => {
    expect(classifySwipe(200, 190, 0, 0, W, H)).toBeNull();
    expect(classifySwipe(0, 0, 0, 0, W, H)).toBeNull();
  });

  it('hints the direction and how far it is', () => {
    expect(swipeHint(60, 0, W, H)).toEqual({ dir: 'right', t: 0.5 });
    expect(swipeHint(0, -400, W, H)).toEqual({ dir: 'up', t: 1 });
    expect(swipeHint(50, 50, W, H)).toBeNull();
  });
});

describe('PointerTracker', () => {
  it('follows a drag and gives its release speed', () => {
    const t = new PointerTracker();
    t.down(1, 100, 100, 0);
    expect(t.move(1, 120, 102, 200)).toMatchObject({ kind: 'drag', dx: 20, dy: 2, stepX: 20, stepY: 2 });
    expect(t.move(1, 150, 104, 300)).toMatchObject({ dx: 50, stepX: 30 });
    t.move(1, 190, 104, 340);
    const end = t.up(1, 190, 104, 340)!;
    expect(end).toMatchObject({ dx: 90, dy: 4, multi: false, tap: false, doubleTap: false });
    // over the last 80 ms: from (150, 104) at 300 to (190, 104) at 340
    expect(end.vx).toBeCloseTo(1);
    expect(t.count).toBe(0);
  });

  it('has no release speed after holding still', () => {
    const t = new PointerTracker();
    t.down(1, 0, 0, 0);
    t.move(1, 60, 0, 50);
    expect(t.up(1, 60, 0, 400)!.vx).toBe(0);
  });

  it('turns a second pointer into a pinch for the rest of the gesture', () => {
    const t = new PointerTracker();
    t.down(1, 100, 100, 0);
    t.down(2, 200, 100, 10);
    expect(t.multi).toBe(true);
    const m = t.move(2, 300, 100, 20)!;
    expect(m.kind).toBe('pinch');
    expect(m.factor).toBeCloseTo(2);
    expect([m.cx, m.cy]).toEqual([200, 100]);
    expect([m.stepX, m.stepY]).toEqual([50, 0]);
    expect(t.up(2, 300, 100, 30)).toBeNull();
    // the finger left behind pans
    expect(t.move(1, 110, 100, 40)).toMatchObject({ kind: 'drag', stepX: 10 });
    expect(t.up(1, 110, 100, 50)).toMatchObject({ multi: true, tap: false });
  });

  it('tells taps and double taps', () => {
    const t = new PointerTracker();
    t.down(1, 50, 50, 0);
    expect(t.up(1, 52, 51, 100)).toMatchObject({ tap: true, doubleTap: false });
    t.down(1, 55, 50, 250);
    expect(t.up(1, 55, 50, 300)).toMatchObject({ tap: true, doubleTap: true });
    // a third tap starts over
    t.down(1, 55, 50, 350);
    expect(t.up(1, 55, 50, 400)).toMatchObject({ tap: true, doubleTap: false });
  });

  it('needs the second tap soon and close', () => {
    const t = new PointerTracker();
    t.down(1, 50, 50, 0);
    t.up(1, 50, 50, 50);
    t.down(1, 50, 50, 500);
    expect(t.up(1, 50, 50, 550)!.doubleTap).toBe(false);
    t.down(1, 150, 50, 600);
    expect(t.up(1, 150, 50, 650)!.doubleTap).toBe(false);
    // a long press is no tap
    t.down(1, 150, 50, 700);
    expect(t.up(1, 150, 50, 1100)!.tap).toBe(false);
  });

  it('forgets a cancelled gesture', () => {
    const t = new PointerTracker();
    t.down(1, 0, 0, 0);
    t.cancel();
    expect(t.count).toBe(0);
    expect(t.move(1, 10, 0, 10)).toBeNull();
    expect(t.up(1, 10, 0, 20)).toBeNull();
  });
});
