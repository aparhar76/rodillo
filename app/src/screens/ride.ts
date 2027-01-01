import { readSettings } from '../workout/settings';
import { pick, Ghost, ghostText } from '../workout/ghost';
import { SavedState, resume, sessions } from '../workout/saved';
import { durationText } from '../workout/physics';
import { wattsMargin, expectedHeartRate, tone, segmentAt, sentSegments, wattsZone, type Mode } from '../workout/target';
import { summarize } from '../workout/summary';
import { climbNotice, locale, upcoming, climbList, type Climb } from '../workout/climbs';
import { Journey, type Reason } from '../workout/journey';
import { store } from '../metrics/store';
import { Quality, preference } from '../metrics/quality';
import { readEnvironment, keepScreenOn } from '../metrics/environment';
import { ValleyTest } from '../metrics/trial';
import { measuring, Watchdog } from '../metrics/watchdog';
import { choice, type Mount } from '../navigation';
import { t as tx, type Key } from '../i18n';
import { confirmNow } from '../widgets/alert';
import { icon } from '../widgets/icons';
import { StepNotice, stepRemaining } from '../widgets/intervals';
import { createStrap } from '../widgets/strip';
import { listenRemote } from '../widgets/remote';
import { beep } from '../widgets/beep';
import { noteIn, DATA, readDashboard, targetText, dress } from '../widgets/dashboard';
import { subsection, SegmentNotice, Countdown, datum, distance, clock, segmentRemaining, one } from '../widgets/texts';
import { sensors } from '../trainer/sensors';
import { library } from '../route/library';
import { trainerGradient, pointAt, type Route, type Segment } from '../route/route';
import { total } from '../workout/workout';
import { createPause } from './pause';
import { saveView, readView, otherHeight, SIGN, next } from '../valley/camera';
import type { SceneView } from '../valley/scene';
import { requestScene, pickUp, release, type Request } from '../valley/borrowed';

const FPS = 30,
  REASON: Record<Reason, Key> = {
    button: 'screens.whyButton',
    halt: 'screens.whyHalt',
    trainer: 'screens.whyTrainer',
    background: 'screens.whyHalt',
  };
/** Session on the route. The data sits over the scenery, in the chosen shape and size (`parts/dashboard.ts`). */
export const mountRiding: Mount = (root, goBack, goTo) => {
  root.innerHTML = `<main class="valley riding loading"><canvas class="scene"></canvas>
    ${DATA}
    <canvas class="mapView" role="img" aria-label="${tx('screens.minimap')}"></canvas>
    <p class="alert" role="status" hidden></p>
    <section class="centre" hidden><p class="num"></p><h2></h2><p class="because"></p><div><button class="primary" data-m="summary">${tx('screens.seeSummary')}</button></div></section>
    <section class="pause" role="dialog" aria-label="${tx('screens.pause')}" hidden></section>
    <button class="round fixes" data-m="pause" aria-label="${tx('screens.pause')}">${icon('pause')}</button>
    <nav class="remotes"><div class="dial"><button data-m="minusSign" aria-label="${tx('screens.less')}">${icon('minusSign')}</button><b data-d="intensity"></b><button data-m="plusSign" aria-label="${tx('screens.more')}">${icon('plusSign')}</button></div><button class="skipBack" data-m="previous" aria-label="${tx('screens.previousBlock')}" hidden>${icon('previousBlock')}</button><button class="width" data-m="phase">${tx('screens.skipWarmUp')}</button><button class="width" data-m="free" hidden></button><div class="trio"><button data-m="view"></button><button class="height" data-m="height" hidden></button><button data-m="sound"></button><button data-m="only"></button></div></nav>
    <p class="waiting" role="status">${tx('screens.preparing')}</p></main>`;
  const $ = <T extends HTMLElement>(q: string) => root.querySelector<T>(q)!,
    main = $('main'),
    put = (q: string, v: string) => {
      const o = $(`[data-d=${q}]`);
      if (o.textContent !== v) o.textContent = v;
    };
  const saved = (k: string, d: boolean) => (localStorage.getItem(k) ?? String(d)) === 'true',
    remotes = $('.remotes'),
    centre = $('.centre'),
    sheet = $('.pause'),
    alert = $('.alert');
  const { shape, mapView } = readDashboard();
  dress(main);
  const cameraRig = readView();
  let sound = saved('valley.sound', true),
    only = saved('riding.only', false),
    alive = true,
    animationId = 0,
    before = 0,
    drawn = 0,
    inProgress = false,
    closedShut = false,
    broken = '',
    resumed = false,
    presents = 0,
    request: Request | null = null;
  let x: Journey | null = null,
    e: SceneView | null = null,
    g: SavedState | null = null,
    r: Route | null = null,
    segments: Segment[] = [],
    strip: ReturnType<typeof createStrap> | null = null,
    a = readSettings(null),
    pause: ReturnType<typeof createPause> | null = null,
    ghost: Ghost | null = null,
    slopes: Climb[] = [],
    moving = false,
    destination: number | null = null,
    halfFace: ReturnType<typeof summarize> | null = null,
    measurements = -1,
    liveSeconds = 0;
  const quality = new Quality(preference()),
    applyTo = () => e?.quality(quality.current);
  let settled = 0;
  let trial: ValleyTest | null = null,
    short = true,
    lateCount0 = 0,
    charges0 = 0;
  const watchdog = new Watchdog();
  let justFinished: number | null = null,
    had = false,
    laps = 0;
  const stepNotice = new StepNotice(),
    notice = new SegmentNotice(),
    behind = new Countdown();
  let remain: number | null = null;
  const takesLong = (m: number, v: number, until: number) => {
    const w = segmentAt(segments, m).current.watts;
    return durationText(r!, () => w, x!.body, { m, v, until });
  };
  const lastOnes: number[] = [];
  /** How much the mode asks for and between which limits plus and minus move it. */
  const dial = () => {
    const q = x?.mode;
    return q?.kind === 'workout' && x!.surfaceFinish
      ? { v: q.scale, text: tx('screens.pct', { v: q.scale }), lo: 50, hi: 100, step: 10 }
      : q?.kind === 'workout'
        ? { v: q.intensity, text: tx('screens.pct', { v: q.intensity }), lo: 50, hi: 130, step: 5 }
        : !q || q.kind === 'erg'
          ? { v: q?.intensity ?? 100, text: tx('screens.pct', { v: q?.intensity ?? 100 }), lo: 80, hi: 120, step: 5 }
          : q.kind === 'fixed'
            ? { v: q.watts, text: `${q.watts} W`, lo: 50, hi: 400, step: 5 }
            : { v: q.scale, text: tx('screens.pct', { v: q.scale }), lo: 50, hi: 100, step: 10 };
  };
  const symbol = (k: string, i: string, sign: string, placed: boolean) => {
    const b = $(`[data-m=${k}]`);
    if (b.getAttribute('aria-label') === sign) return;
    b.innerHTML = icon(i);
    b.setAttribute('aria-label', sign);
    b.setAttribute('aria-pressed', String(placed));
  };
  const drawSign = () => {
    symbol('view', cameraRig.view === 'drone' ? 'drone' : 'cameraRig', SIGN[next(cameraRig.view)], cameraRig.view !== 'after');
    const alt = $('[data-m=height]');
    alt.hidden = cameraRig.view !== 'drone';
    alt.textContent = `${cameraRig.height} m`;
    alt.setAttribute('aria-label', tx('screens.droneHeight', { h: cameraRig.height, next: otherHeight(cameraRig.height) }));
    symbol('sound', sound ? 'sound' : 'muted', sound ? tx('screens.soundOff') : tx('screens.soundOn'), !sound);
    symbol('only', only ? 'data' : 'scenery', only ? tx('screens.showData') : tx('screens.onlyScenery'), only);
    const q = dial();
    put('intensity', q.text);
    $<HTMLButtonElement>('[data-m=minusSign]').disabled = q.v <= q.lo;
    $<HTMLButtonElement>('[data-m=plusSign]').disabled = q.v >= q.hi;
    main.classList.toggle('only', only);
  };
  let hush = () => {},
    hide = 0;
  const peekOut = () => {
    remotes.classList.remove('concealed');
    clearTimeout(hide);
    hide = window.setTimeout(() => remotes.classList.add('concealed'), 7000);
  };
  main.addEventListener('pointerdown', peekOut);
  peekOut();
  const al = (k: string, f: () => void) =>
    $(`[data-m=${k}]`).addEventListener('click', () => {
      f();
      if (alive) {
        drawSign();
        paint();
      }
    });
  const planAhead = () => {
    if (!x || !r) return;
    segments = x.mode.kind === 'erg' ? sentSegments(r, x.mode.intensity, a) : [];
    strip!.segments(segments, a.ftp);
    intervals();
    pause!.segments(segments, a.ftp);
  };
  /** The strip shows the blocks while there is workout left. */
  const intervals = () => {
    const q = x?.mode;
    strip?.workout(
      q?.kind === 'workout' && x!.step && x!.phase === 'route' ? q.workout : null,
      q?.kind === 'workout' ? q.intensity : 100,
      a,
    );
  };
  const move = (d: number) => {
    if (!x) return;
    const q = dial(),
      v = Math.min(q.hi, Math.max(q.lo, q.v + d * q.step));
    const done = x.surfaceFinish;
    x.mode =
      x.mode.kind === 'workout'
        ? done
          ? { ...x.mode, scale: v }
          : { ...x.mode, intensity: v }
        : x.mode.kind === 'erg'
          ? { kind: 'erg', intensity: v }
          : x.mode.kind === 'fixed'
            ? { kind: 'fixed', watts: v }
            : { kind: 'gradient', scale: v };
    localStorage.setItem(
      done ? 'scale' : { erg: 'intensity', fixed: 'fixedOnes', gradient: 'scale', workout: 'workoutIntensity' }[x.mode.kind],
      String(v),
    );
    planAhead();
  };
  /** From guided watts to the real climb and back, without stopping: the trainer ramps in both directions. */
  const otherMode = (): Mode | null => {
    if (!x || !r || x.surfaceFinish) return null;
    if (x.mode.kind !== 'gradient') return { kind: 'gradient', scale: Number(localStorage.getItem('scale')) || 100 };
    return x.other ?? (r.segments?.length ? { kind: 'erg', intensity: Number(localStorage.getItem('intensity')) || 100 } : null);
  };
  const alternate = () => {
    const q = otherMode();
    if (!x || !q) return;
    x.other = x.mode;
    x.mode = q;
    lastOnes.length = settled = 0;
    planAhead();
  };
  /** Ghost clock: moving time without the warm-up. */
  const motion = () => (x ? x.fineSeconds - x.routeStart : 0);
  /** Takes the bike to another point. If another is requested while loading, the last one wins. */
  const travel = async (m: number): Promise<void> => {
    if (!x || !e) return;
    x.skip(m);
    destination = x.m;
    paint();
    if (moving) return;
    moving = x.held = true;
    const notice1 = setTimeout(() => {
      $('.waiting').textContent = tx('screens.loadingScenery');
      $('.waiting').hidden = false;
    }, 300);
    try {
      while (destination !== null && alive) {
        const q: number = destination;
        destination = null;
        await e.goTo(q);
      }
    } finally {
      clearTimeout(notice1);
      if (alive) {
        $('.waiting').hidden = true;
        moving = x.held = false;
        ghost?.align(x.m, motion());
        before = drawn = performance.now();
        paint();
      }
    }
  };
  /** The route has ended with the workout unfinished: the scenery changes back to the start while seconds and watts carry on. */
  const anotherTurn = async (): Promise<void> => {
    if (!x || !e || moving) return;
    moving = true;
    $('.waiting').textContent = tx('screens.backToStart');
    $('.waiting').hidden = false;
    try {
      await e.goTo(x.m);
    } finally {
      if (alive) {
        $('.waiting').hidden = true;
        moving = false;
        ghost?.align(x.m, motion());
        before = drawn = performance.now();
        paint();
      }
    }
    if (alive && destination !== null) void travel(destination); // in the meantime it was paused and another point chosen
  };
  al('pause', () => {
    if (x?.state === 'pause') x.resumeRide();
    else x?.pauseNow('button');
  });
  al('minusSign', () => move(-1));
  al('plusSign', () => move(1));
  al('free', alternate);
  al('previous', () => {
    x?.previousBlock();
    settled = 0;
  });
  al('phase', () => {
    if (x?.phase === 'route') {
      had ||= !!x.step;
      x.skipBlock();
      settled = 0;
      return;
    }
    const beforePhase = x?.phase;
    x?.skipPhase();
    if (beforePhase === 'warm') ghost?.align(x!.m, 0);
  });
  al('view', () => {
    cameraRig.view = next(cameraRig.view);
    saveView(cameraRig);
  });
  al('height', () => {
    cameraRig.height = otherHeight(cameraRig.height);
    saveView(cameraRig);
  });
  al('sound', () => {
    sound = !sound;
    localStorage.setItem('valley.sound', String(sound));
    e?.sound(sound);
  });
  al('only', () => {
    only = !only;
    localStorage.setItem('riding.only', String(only));
  });
  /** A finished session is always saved as such, even if you leave before it finishes writing. */
  /** A few seconds are not a session: nothing is saved until the first minute. */
  const valid = () => !!x && (x.seconds >= 60 || resumed);
  const ensure = () => {
    if (valid() && x?.samples.length && !closedShut) void (x.state === 'ended' ? g!.closeUp(x) : g!.save(x));
  };
  const end = () => {
    if (x?.state === 'ended' || !x) goBack();
    else if (x.state === 'awaiting' && !x.samples.length) goBack();
    else {
      x.end();
      void second();
    }
  };
  al('summary', () => {
    if (!x || !g) return;
    if (!valid()) {
      goBack();
      return;
    }
    ensure();
    choice.session = g.photo(x);
    goTo('summary');
  });

  function paint(): void {
    if (!x || !r || !alive) return;
    const l = sensors.readings(),
      obj = x.target,
      w = l.watts,
      onPause = x.state === 'pause',
      finale = x.state === 'ended';
    put('w', datum(w));
    put('rpm', datum(l.rpm));
    put('ppm', datum(l.ppm));
    $('.watts').dataset.digits = String(datum(w).length);
    const average = lastOnes.length ? lastOnes.reduce((s, v) => s + v, 0) / lastOnes.length : 0,
      commands = sensors.session?.confirmed;
    const judges = settled >= 8 && lastOnes.length >= 5 && commands?.kind === 'watts',
      margin = judges ? wattsMargin(commands.value) : 0,
      goes = judges ? subsection(average, commands.value) : '';
    const t = judges ? tone(average, commands.value - margin, commands.value + margin, margin) : '';
    $('.power').dataset.tone = t;
    put('obj', targetText(shape, obj));
    put(
      'detour',
      goes
        ? `${goes === 'lowPart' ? '↑' : '↓'} ${Math.abs(Math.round(average - commands!.value))}`
        : shape === 'computer' && t
          ? tx('screens.onTargetNow')
          : '',
    );
    // During a ramp the needle is measured against what the trainer is being asked now, not against the end of the ramp.
    noteIn(main, lastOnes.length ? average : w, obj === null ? null : commands?.kind === 'watts' ? commands.value : obj, judges);
    const ep = expectedHeartRate(x.samples, a.ftp, a.maxHeartRate);
    put('expected', ep ? tx('screens.expectedRange', { from: ep.from, to: ep.to }) : '');
    $('.heartRate').dataset.tone = ep?.pavement && l.ppm ? tone(l.ppm, ep.from, ep.to, 10) : '';
    put(
      'remaining',
      x.mode.kind === 'workout' && x.step ? clock(total(x.mode.workout) - x.tWorkout) : distance(Math.max(0, r.extent - x.m)),
    );
    put('timeValue', clock(x.fineSeconds));

    const block = x.phase === 'route' ? x.step : null;
    intervals();
    $('[data-m=previous]').hidden = x.phase !== 'route' || !x.canGoBack;
    $('[data-m=phase]').hidden = x.phase === 'route' && !block;
    const other = x.phase === 'route' ? otherMode() : null;
    $('[data-m=free]').hidden = !other;
    if (other) {
      const q =
        other.kind === 'gradient'
          ? tx('screens.freeRide')
          : other.kind === 'erg'
            ? tx('screens.backToErg')
            : other.kind === 'workout'
              ? tx('screens.backToWorkout')
              : tx('screens.backToFixed');
      if ($('[data-m=free]').textContent !== q) $('[data-m=free]').textContent = q;
    }
    $('[data-m=phase]').textContent = block
      ? tx('screens.skipBlock')
      : x.phase === 'calm'
        ? tx('screens.endCoolDown')
        : tx('screens.skipWarmUp');
    const village = upcoming(r, x.m),
      slope = slopes.find((q) => x!.m >= q.start - 30 && x!.m < q.until);
    put('village', village ? `${village.name}, ${distance(village.m - x.m)}` : '');
    // With the real slope there is no watts segment: in its place goes what is left of the climb.
    const guidedMode = x.phase === 'route' && x.mode.kind === 'erg',
      free = x.mode.kind === 'gradient' || x.surfaceFinish,
      onSlope = x.phase === 'route' && free && !!slope,
      slopeLeft = slope ? distance(slope.until - x.m) : '',
      climbs = slope ? Math.max(0, Math.round(pointAt(r, slope.until).y - pointAt(r, x.m).y)) : 0;
    const q =
      x.phase !== 'route'
        ? { remains: clock(x.phaseRemaining), then_: x.phase === 'warm' ? tx('screens.warmingUp') : tx('screens.coolDown'), watts: null }
        : block && x.mode.kind === 'workout'
          ? stepRemaining(block, block.remaining, x.mode.intensity, a)
          : guidedMode
            ? segmentRemaining(segments, x.m, x.kmh, remain)
            : onSlope
              ? { remains: slopeLeft, then_: tx('screens.andClimb', { m: climbs }), watts: null }
              : {
                  remains: '',
                  then_:
                    x.mode.kind === 'fixed'
                      ? tx('screens.toTheEnd')
                      : tx('screens.modeGradient', { v: x.mode.kind === 'workout' ? x.mode.scale : dial().v }),
                  watts: null,
                };
    // With guided watts the strip shows the segments, which are what has to be met; otherwise, the climb you are on.
    strip!.slope(slope && x.phase === 'route' && x.mode.kind !== 'erg' && !block ? slope : null);
    strip!.place3(x.m, x.tWorkout);
    put('asks', block?.step.rpm ? `, ${block.step.rpm}` : '');
    put('remains', q.remains);
    put('then_', q.then_);
    $('.then_').dataset.z = q.watts === null ? '' : String(wattsZone(q.watts, a.ftp));
    put(
      'climb',
      slope && !onSlope
        ? tx('screens.onClimb', { pct: one(slope.average), distance: slopeLeft, m: climbs })
        : slope || x.phase !== 'route'
          ? ''
          : climbNotice(slopes, x.m),
    );
    put('other', ghost && x.phase === 'route' && x.samples.length ? ghostText(ghost.difference(x.m, motion())) : '');
    const fallen = sensors.session?.state !== 'ready',
      c = x.state === 'count',
      waiting = x.state === 'awaiting';
    centre.hidden = !(c || finale || waiting);
    main.classList.toggle('still', onPause || finale);
    sheet.hidden = !onPause;
    $('.num').textContent = c ? String(x.count) : '';
    $('[data-m=summary]').hidden = !finale;
    $('[data-m=summary]').textContent = valid() ? tx('screens.seeSummary') : tx('screens.backHome');
    $<HTMLButtonElement>('[data-m=pause]').disabled = waiting || finale;
    if (onPause) {
      if (measurements !== x.samples.length) {
        measurements = x.samples.length;
        halfFace = summarize(g!.photo(x));
      }
      const q = halfFace!;
      pause!.paint({
        m: x.m,
        title: tx('screens.paused'),
        reason: tx(REASON[fallen ? 'trainer' : x.reason === 'trainer' ? 'halt' : (x.reason ?? 'button')]),
        target: obj === null ? '' : `${obj} W`,
        locale: locale(r, x.m),
        seconds: x.seconds,
        done: x.done,
        watts: q.watts,
        heartRate: q.heartRate,
        kj: q.kj,
        resumeRide: !fallen && !moving,
      });
    }
    centre.querySelector('h2')!.textContent = finale ? tx('screens.finished') : waiting ? tx('screens.pedalToStart') : '';
    const vs = x.samples.filter((q) => q.w !== null),
      meanW = vs.length ? Math.round(vs.reduce((s, q) => s + q.w!, 0) / vs.length) : null;
    $('.because').textContent = finale
      ? `${tx('screens.rideDone', { distance: distance(x.done), time: clock(x.seconds) })}${meanW === null ? '' : tx('screens.rideDoneWatts', { w: meanW })}. ${g?.notice ? g.notice : tx(valid() ? 'screens.savedOnIpad' : 'screens.tooShort')}${trial?.result ? `. ${trial.result.passes ? tx('screens.testPassed') : tx('screens.testFailed', { reason: trial.result.reasons[0] ?? '' })}` : ''}`
      : waiting && obj !== null
        ? tx('screens.firstTarget', { w: obj })
        : '';
    const changeNow =
      x.state === 'rolling' && x.phase === 'route'
        ? x.mode.kind === 'workout'
          ? stepNotice.watch(block, x.mode.intensity, a)
          : notice.watch(segments, x.m, x.kmh, remain)
        : null;
    if (changeNow?.isNew && sound) beep();
    const text =
      broken ||
      (x.state === 'rolling' && sensors.session?.notice) ||
      g?.notice ||
      (sensors.session?.intruder ? tx('screens.intruder') : '') ||
      (x.isProtected ? tx('screens.lowCadence') : '') ||
      changeNow?.text ||
      (justFinished !== null && x.surfaceFinish && x.seconds - justFinished < 15 && x.state === 'rolling' ? tx('screens.workoutDone') : '');
    alert.hidden = !text || finale;
    if (alert.textContent !== text) alert.textContent = text;
  }
  /** The measurement only counts what is pedaled with the scenery moving: no pauses, nor the standstill cool-down at the finish. */
  const count = () => x?.state === 'rolling' && !moving && !!r && x.m < r.extent - 1;
  const descend = () => {
    applyTo();
    if (trial) watchdog.descend(Math.floor(trial.minutes) + 1, quality.current.sharpness);
  };
  async function second(): Promise<void> {
    if (++liveSeconds % 20 === 0)
      void readEnvironment(quality.current.sharpness).then((q) => {
        if (alive && quality.environment(q.thermal, q.battery)) descend();
      });
    await sensors.tick();
    if (!x || !alive) return;
    const l = sensors.readings(),
      wasWarming = x.phase === 'warm';
    had ||= !!x.step;
    await x.tick(l);
    if (had && x.surfaceFinish) {
      had = false;
      justFinished = x.seconds;
      drawSign();
    }
    if (wasWarming && x.phase === 'route') ghost?.align(x.m, motion());
    if (l.watts !== null && x.state === 'rolling') {
      lastOnes.push(l.watts);
      if (lastOnes.length > 5) lastOnes.shift();
    } else lastOnes.length = 0;
    // During a ramp the trainer is still on its way: compliance is not judged there.
    settled = x.state === 'rolling' && !x.isProtected && sensors.session?.confirmed?.value === x.target ? settled + 1 : 0;
    if (trial && !trial.finished) {
      const s = sensors.session;
      watchdog.watch({
        rolling: x.state === 'rolling',
        trainer: s?.state ?? '',
        strip: sensors.strip?.state ?? '',
        ppm: l.ppm,
        w: l.watts,
        obj: settled >= 8 && s?.confirmed?.kind === 'watts' ? s.confirmed.value : null,
        minute: Math.floor(trial.minutes) + 1,
      });
      await (x.state === 'ended' ? trial.end() : trial.tick()).catch(() => {});
    }
    if (valid() && x.samples.length && !closedShut) {
      if (x.state === 'ended') {
        await g!.closeUp(x);
        closedShut = !g!.notice;
      } else await g!.tick(x);
    }
    paint();
  }
  const heartRate = setInterval(() => {
    if (inProgress) return;
    inProgress = true;
    second()
      .catch((f: unknown) => {
        broken = f instanceof Error ? f.message : tx('screens.sessionFailed');
        paint();
      })
      .finally(() => {
        inProgress = false;
      });
  }, 1000);
  const hiddenOne = () => {
    if (document.hidden) {
      x?.markAbsent();
      ensure();
      if (!short) {
        short = true;
        trial?.gap('background');
      }
    } else before = drawn = performance.now();
  };
  document.addEventListener('visibilitychange', hiddenOne);
  const cutOff = () => {
    if (alive) {
      trial?.failNow(tx('screens.graphicsCutReason'));
      broken = tx('screens.graphicsCut');
      paint();
    }
  };
  const onFrame = (now: number) => {
    if (!alive) return;
    animationId = requestAnimationFrame(onFrame);
    if (now - drawn < 1000 / FPS - 4) return;
    const ms = now - before,
      dt = Math.min(0.5, ms / 1000);
    drawn = before = now;
    if (!x || !e || !r || moving) return;
    if (count()) {
      short = false;
      trial?.videoFrame(ms, x.m);
    } else if (!short) {
      short = true;
      trial?.gap(x.state === 'pause' ? 'pause' : 'stopped');
    }
    if (quality.image(ms)) descend();
    x.onFrame(dt);
    if (x.laps !== laps) {
      laps = x.laps;
      void anotherTurn();
      return;
    }
    const rolling = x.state === 'rolling';
    if (!broken) {
      if (presents > 0) presents = Math.max(0, presents - dt / 1.7);
      e.place({
        effort: rolling ? { watts: sensors.readings().watts ?? 0, ftp: a.ftp } : null,
        presents: presents < 0.5 ? 4 * presents ** 3 : 1 - (2 - 2 * presents) ** 3 / 2,
        m: x.m,
        kmh: x.kmh,
        rpm: rolling ? (sensors.readings().rpm ?? 0) : 0,
        dt: Math.min(0.1, dt),
        firstOne: cameraRig.view === 'firstOne',
        drone: cameraRig.view === 'drone' ? cameraRig.height : null,
        ghost: ghost && x.phase === 'route' ? ghost.meterAt(motion()) : null,
      });
      e.draw();
    }
    put('kmh', one(x.kmh));
    put('gradient', one(trainerGradient(r, x.m)));
    // The clocks are painted here and not once a second: otherwise, now and then they skip one.
    if (rolling) {
      put('timeValue', clock(x.fineSeconds));
      remain = x.mode.kind === 'erg' && x.phase === 'route' ? behind.watch(segments, x.m, x.kmh, now / 1000, takesLong) : null;
      if (remain !== null) put('remains', segmentRemaining(segments, x.m, x.kmh, remain).remains);
      const q = x.phase === 'route' ? x.step : null;
      if (q) put('remains', clock(Math.max(1, Math.ceil(q.remaining - (x.fineSeconds - x.seconds) - 0.05))));
    } else remain = null;
  };
  void (async () => {
    const s = sensors.session;
    if (!s) throw new Error(tx('screens.connectBefore'));
    const preview = choice.resume,
      { route, read } = await library.open(preview?.route ?? choice.route);
    if (!alive) return;
    r = route;
    a = { ...readSettings(route), ...(preview?.settings ?? {}) };
    const isNew = preview
        ? resume(preview, route, s)
        : new Journey(route, s, choice.mode, a, choice.start, undefined, undefined, choice.extras),
      which = preview ? (preview.rival?.which ?? null) : choice.rival,
      rival = which && pick(route, await sessions(store, route.id).catch(() => []), which);
    if (!alive) return;
    if (rival) {
      ghost = new Ghost(rival, route.extent, isNew.m);
      if (preview?.rival) ghost.offset = preview.rival.offset;
    }
    slopes = climbList(route);
    g = new SavedState(store, route, a, undefined, undefined, preview ?? undefined);
    if (!preview) g.simulatedOne = sensors.simulatedOnes;
    else if (sensors.simulatedOnes) g.simulatedOne = true;
    g.rival = () => (ghost && which ? { which, offset: ghost.offset } : null);
    choice.resume = null;
    resumed = !!preview;
    pause = createPause(sheet, route, {
      goTo: (m) => void travel(m),
      resumeRide: () => {
        x?.resumeRide();
        paint();
      },
    });
    strip = createStrap($('.segment .strip'), route);
    const calmDown = document.createElement('button'),
      finish = document.createElement('button');
    calmDown.textContent = tx('screens.coolDown5');
    finish.textContent = tx('screens.finish');
    pause.actions.append(calmDown, finish);
    calmDown.addEventListener('click', () => {
      x?.coolDown();
      x?.resumeRide();
      paint();
    });
    finish.addEventListener('click', () => {
      void confirmNow(tx('screens.finishTitle'), tx('screens.finishText'), tx('screens.finish'), false).then((yes) => {
        if (yes && alive) end();
      });
    });
    keepScreenOn(true);
    const borrowed = await pickUp(route.id);
    if (!alive) {
      borrowed?.release();
      return;
    }
    request = borrowed ?? requestScene(route, read, isNew.m);
    const items = await request.promise;
    if (!alive) return;
    $('.scene').replaceWith(items.drawingArea);
    items.mapView.hidden = !mapView;
    $('.mapView').replaceWith(items.mapView);
    items.drawingArea.addEventListener('webglcontextlost', cutOff);
    await items.scene.goTo(isNew.m);
    if (!alive) return;
    items.scene.sound(sound);
    presents = borrowed && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 0;
    const newRecord = items.scene;
    e = newRecord;
    applyTo();
    x = isNew;
    if (measuring()) {
      lateCount0 = newRecord.world.lateCount;
      charges0 = newRecord.world.charges;
      trial = new ValleyTest(
        store,
        () => readEnvironment(quality.current.sharpness),
        undefined,
        undefined,
        () => watchdog.report(newRecord.world.lateCount - lateCount0, newRecord.world.charges - charges0),
      );
    }
    $('.waiting').hidden = true;
    main.classList.remove('loading');
    before = drawn = performance.now();
    planAhead();
    drawSign();
    paint();
    peekOut();
    // While paused only resuming is possible: changing camera or watts without seeing it is confusing.
    hush = listenRemote((q) => {
      if (q === 'pause' || x?.state !== 'pause') $(`[data-m=${q}]`).click();
    }, route.name);
    animationId = requestAnimationFrame(onFrame);
    if (import.meta.env.DEV) Object.assign(window, { __session: { x, sensors, second, paint, route, travel }, __demo: { ready: true } });
  })().catch((f: unknown) => {
    if (alive) {
      const p = $('.waiting');
      p.textContent = f instanceof Error ? f.message : tx('screens.couldNotOpen');
      const b = document.createElement('button');
      b.textContent = tx('screens.goBack');
      b.addEventListener('click', goBack);
      p.append(document.createElement('br'), b);
    }
  });
  return () => {
    alive = false;
    hush();
    cancelAnimationFrame(animationId);
    clearInterval(heartRate);
    clearTimeout(hide);
    document.removeEventListener('visibilitychange', hiddenOne);
    ensure();
    if (trial && trial.minutes >= 1) void trial.end().catch(() => {});
    void sensors.session?.send({ kind: 'gradient', value: 0 });
    request?.release();
    release();
  };
};
