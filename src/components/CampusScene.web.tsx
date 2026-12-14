import { useEffect, useRef, useState } from 'react';
import BurnabyLandscape from './BurnabyLandscape.web';
import { drawRaccoon, greetingPose, walkingDistance, walkingPose, STAGE } from './campusRaccoon';

export default function CampusScene() {
  const track = useRef<HTMLDivElement>(null);
  const mascot = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const elapsed = useRef(0);

  useEffect(() => {
    const lane = track.current;
    const canvas = mascot.current;
    if (!lane || !canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let last: number | undefined;
    let size = 0;
    let distance = 0;

    const paint = () => {
      const pose = reduced.matches ? greetingPose : walkingPose(elapsed.current, distance);
      const offset = pose.progress * distance * size / STAGE;
      canvas.style.transform = `translate3d(${offset}px, 0, 0)`;
      drawRaccoon(context, pose);
    };

    function animate(now: number) {
      // Follow the display refresh rate. Bound the step after a long main-thread stall.
      if (last !== undefined) elapsed.current += Math.min(now - last, 50) / 1000;
      last = now;
      paint();
      frame = requestAnimationFrame(animate);
    }

    // The track is only laid out on wide sign-in and sign-up screens.
    const resize = () => {
      cancelAnimationFrame(frame);
      last = undefined;
      if (document.hidden) return;
      const { width, height } = lane.getBoundingClientRect();
      if (!width || !height) return;
      size = height;
      distance = walkingDistance(width, size);
      const pixels = Math.round(size * Math.min(window.devicePixelRatio, 2));
      canvas.width = canvas.height = pixels;
      context.setTransform(pixels / STAGE, 0, 0, pixels / STAGE, 0, 0);
      paint();
      if (!paused && !reduced.matches) frame = requestAnimationFrame(animate);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(lane);
    reduced.addEventListener('change', resize);
    document.addEventListener('visibilitychange', resize);
    return () => {
      observer.disconnect();
      reduced.removeEventListener('change', resize);
      document.removeEventListener('visibilitychange', resize);
      cancelAnimationFrame(frame);
    };
  }, [paused]);

  const action = paused ? 'Play animation' : 'Pause animation';
  return (
    <div className="clu-campus">
      <BurnabyLandscape />
      <div className="clu-campus-track" ref={track} aria-hidden="true">
        <canvas ref={mascot} />
      </div>
      <button className="clu-campus-toggle" type="button" aria-label={action}
        title={action} onClick={() => setPaused(value => !value)}>
        <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">
          <path d={paused ? 'M5 3 Q5 1 7 2 L18 9 Q19 10 18 11 L7 18 Q5 19 5 17Z'
            : 'M4 3h4v14H4zM12 3h4v14h-4z'} />
        </svg>
      </button>
    </div>
  );
}
