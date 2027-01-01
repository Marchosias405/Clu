import { Image } from 'expo-image';
import { useVisibleMotion } from '@/lib/useVisibleAnimationPhase';

const still = require('../assets/images/tab-raccoons/requests-rest.webp');
const loop = require('../assets/images/tab-raccoons/requests-loop.webp');

export default function RequestMascot({ size = 88 }: { size?: number }) {
  const animate = useVisibleMotion();
  return (
    <Image
      accessible={false}
      aria-hidden
      pointerEvents="none"
      source={animate ? loop : still}
      placeholder={still}
      contentFit="contain"
      placeholderContentFit="contain"
      transition={0}
      style={{ width: size, height: size }}
    />
  );
}
