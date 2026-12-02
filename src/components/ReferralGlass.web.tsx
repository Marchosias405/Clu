import React from 'react';
import { GlassCard } from '../../vendor/liquid-glass/glass-card';

export default function ReferralGlass({ children }: React.PropsWithChildren) {
  return (
    <div className="clu-invite-backdrop">
      <GlassCard className="clu-invite-glass" blur={4} tint={0.62}>
        {children}
      </GlassCard>
    </div>
  );
}
