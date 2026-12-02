import { useId } from 'react';
import type { ProfileVisibilitySettingProps } from './ProfileVisibilitySetting';
import './profile-pages.css';

export default function ProfileVisibilitySetting({
  label, hint, value, disabled, onValueChange, boxed,
}: ProfileVisibilitySettingProps) {
  const hintId = useId();
  return (
    <label className={boxed ? 'clu-visibility-setting clu-visibility-boxed' : 'clu-visibility-setting'}>
      <span className="clu-visibility-copy">
        <strong>{label}</strong>
        <span id={hintId}>{hint}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-describedby={hintId}
        checked={value}
        disabled={disabled}
        onChange={event => onValueChange(event.currentTarget.checked)}
      />
      <span aria-hidden="true" className="clu-visibility-track" />
    </label>
  );
}
