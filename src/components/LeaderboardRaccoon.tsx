import { fromByteArray } from 'base64-js';
import { Image } from 'expo-image';
import { useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useVisibleAnimationPhase } from '@/lib/useVisibleAnimationPhase';

// Static local art shares one coordinate system. Only the transforms animate.
const width = 155;
const height = 145;
const fallback = require('../assets/images/visibility/visible.png');

function layer(paths: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"
    viewBox="0 0 ${width} ${height}" stroke="#432421" stroke-width="2.55" stroke-linecap="round"
    stroke-linejoin="round" fill="#a7785e">${paths}</svg>`;
  const bytes = Uint8Array.from(svg, char => char.charCodeAt(0));
  return { uri: `data:image/svg+xml;base64,${fromByteArray(bytes)}` };
}

function mirrored(paths: string) {
  return `${paths}<g transform="translate(146 0) scale(-1 1)">${paths}</g>`;
}

const ears = mirrored(`
  <path fill="#ffebc7" d="M26 51C14 32 20 10 29 9Q42 7 58 29L39 49Z"/>
  <path fill="#553733" d="M29 43C23 33 23 14 31 16Q40 17 48 31Z" stroke="none"/>
  <path d="M29 39Q25 18 39 33Z" stroke="none" fill="#cf8c76"/>`);

const mask = mirrored(`
  <path fill="#fff0d2" stroke="none" d="M71 65C66 40 52 41 39 52Q32 58 17 58L33 78 57 87Z"/>
  <path fill="#472e2b" stroke="none" d="M71 75C67 50 54 47 40 57Q30 64 17 61C25 70 33 71 38 71L32 73Q46 83 60 79Z"/>
  <path fill="none" d="M45 47q6-7 14-5"/>
  <ellipse cx="39" cy="80" rx="6.2" ry="2.6" fill="#eda786" stroke="none"/>`);

const eyes = [55.5, 90.5].map(x => `
  <g transform="translate(${x} 71)" stroke="none">
    <ellipse rx="8.2" ry="10.1" fill="#fff4d9"/>
    <ellipse cx="-.6" cy="1" rx="6.5" ry="8.7" fill="#311e1e"/>
    <path d="M-5 4Q0 8 4 4Q1 12-5 4" fill="#9c5e38"/>
    <circle cx="-2.2" cy="-2.7" r="2.65" fill="white"/>
    <circle cx="2" cy="1.8" r="1.2" fill="white"/>
  </g>`).join('');

const mascot = layer(`
  <path d="M54 129Q28 140 14 119C3 102 5 80 16 81 31 82 30 105 51 103Z" fill="#8e614a"/>
  <path d="M9 103C4 75 20 77 27 92Q16 91 9 103M12 113Q20 99 32 99L41 103Q24 106 21 124ZM31 131Q31 118 41 114L46 133" stroke="none" fill="#4a302b"/>
  <path d="M52 92Q32 107 38 137Q67 149 105 137Q111 107 93 92Z"/>
  <path d="M52 136Q53 109 72 108T94 138Q74 144 52 136" fill="#ffebc9" stroke="none"/>
  <path d="M53 95q-14 4-25 23l6 1-1 6 9 1 4 2 17-26Z" fill="#b82a30"/>
  <path d="m37 116 12-13m-7 19 11-14" stroke="#791a26" fill="none" stroke-width="1.5"/>
  <path fill="#be3030" d="M38 95C41 87 48 85 52 86L100 87Q114 100 102 107C87 116 48 112 40 105Q36 101 38 95Z"/>
  <path d="M43 98Q70 111 104 98" stroke="#f06440" stroke-width="4" fill="none"/>
  <path d="m46 97-2 8m9-6-2 9m9-7-2 8m10-7-1 9m9-9-1 9m9-9 1 8m7-10 1 9m6-10 2 7" stroke="#821a26" stroke-width="1.6"/>
  ${ears}
  <path d="M12 56C30 56 34 21 67 23L62 17Q72 17 77 22L85 14 84 24C116 27 117 53 134 56L127 63 135 63Q132 73 122 78L129 78Q111 100 74 101 34 100 17 78L24 78Q14 74 10 63L18 63Z" fill="#b78c70"/>
  <path d="M13 64Q38 69 46 53 59 38 72 70 84 38 100 53 112 69 132 64L119 73 123 73 114 80 123 80Q103 100 73 99 40 99 22 80L33 81 22 73 29 74Z" stroke="none" fill="#ffebcc"/>
  ${mask}
  <path d="M59 82Q72 64 87 82L74 94Z" stroke="none" fill="#ffebcc"/>
  ${eyes}
  <path d="M66 80C66 74 80 74 80 80Q73 89 66 80Z" stroke="none" fill="#361d1c"/>
  <path d="M69.5 78Q71 77 73 77" stroke-width="1.4" stroke="#daab90"/>
  <path d="M63 85Q73 96 83 85" fill="#8f3630" stroke-width="2.2"/>
  <path d="M69 88Q73 86 77 88Q73 91 69 88" fill="#ffad8f" stroke="none"/>
  <path d="m67 30 4 7m7-7-1 6" stroke-width="1.75" stroke="#87614b"/>
  <path fill="#5c3832" d="M44 110q9-3 15 7c7-4 12 8 5 11l-2 3q-10 6-20-6-7-8 2-15Z"/>
  <path stroke="#341f1e" d="m58 123 1.5 3m-6 0 2 3" stroke-width="1.5"/>`);

const paw = layer(`
  <path d="M97 110Q113 111 114 100C108 88 114 82 119 91Q120 77 126 84Q134 80 134 90Q144 90 138 104C124 130 101 136 97 126Z" fill="#5a3730"/>
  <path d="M120 101Q124 91 130 100Q128 106 120 101M120 93l1-2m5 0 1-2m6 5 1-2" stroke="#e29984" stroke-width="3.1" fill="#e29984"/>`);

const glints = layer(`
  <path d="M10 34Q11 44 18 45Q11 46 10 56Q9 46 2 45Q9 44 10 34Z
    M136 18Q137 26 143 27Q137 28 136 36Q135 28 129 27Q135 26 136 18Z
    M147 47Q148 53 152 54Q148 55 147 61Q146 55 142 54Q146 53 147 47Z" stroke="none" fill="#e6a135"/>`);

export function LeaderboardRaccoon({ size }: { size: number }) {
  const phase = useVisibleAnimationPhase(4600);
  const [useFallback, setUseFallback] = useState(false);
  const unit = size / width;
  const lift = phase.interpolate({
    inputRange: [0, 0.16, 0.38, 0.5, 0.75, 1],
    outputRange: [0, -4, -1, 0, -2, 0].map(y => y * unit),
  });
  const wave = phase.interpolate({
    inputRange: [0, 0.08, 0.16, 0.24, 0.32, 0.4, 0.5, 1],
    outputRange: ['0deg', '13deg', '-12deg', '13deg', '-12deg', '8deg', '0deg', '0deg'],
  });
  const shimmer = phase.interpolate({
    inputRange: [0, 0.16, 0.32, 0.5, 0.75, 1],
    outputRange: [0.45, 1, 0.5, 1, 0.35, 0.45],
  });
  // Rotate about the shoulder in the original drawing.
  const x = (101 - width / 2) * unit;
  const y = (118 - height / 2) * unit;
  const imageProps = {
    accessible: false, style: StyleSheet.absoluteFill, transition: 0,
    cachePolicy: 'memory' as const, onError: () => setUseFallback(true),
  };

  return (
    <View accessible={false} aria-hidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" style={{ width: size, height: height * unit }}>
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateY: lift }] }]}>
        {useFallback ? <Image accessible={false} source={fallback} style={StyleSheet.absoluteFill} contentFit="contain" /> : (
          <>
            <Image {...imageProps} source={mascot} />
            <Animated.View style={[StyleSheet.absoluteFill, { transform: [
              { translateX: x }, { translateY: y }, { rotate: wave }, { translateX: -x }, { translateY: -y },
            ] }]}>
              <Image {...imageProps} source={paw} />
            </Animated.View>
            <Animated.View style={[StyleSheet.absoluteFill, { opacity: shimmer }]}>
              <Image {...imageProps} source={glints} />
            </Animated.View>
          </>
        )}
      </Animated.View>
    </View>
  );
}
