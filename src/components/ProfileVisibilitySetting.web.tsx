import { useId } from 'react';
import { Asset } from 'expo-asset';
import type { ProfileVisibilitySettingProps } from './ProfileVisibilitySetting';
import { visibilitySwitchStates } from './visibilitySwitchStates';
import './profile-pages.css';

export default function ProfileVisibilitySetting({
  label, hint, value, disabled, onValueChange, boxed,
}: ProfileVisibilitySettingProps) {
  const hintId = useId();
  const state = value ? visibilitySwitchStates.visible : visibilitySwitchStates.hidden;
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
      <span aria-hidden="true" className="clu-visibility-track">
        <img alt="" className="clu-visibility-thumb" src={Asset.fromModule(state.image).uri} />
        <span className="clu-visibility-state">{boxed ? state.profileLabel : state.linkLabel}</span>
      </span>
    </label>
  );
}
