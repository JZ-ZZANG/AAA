type RemoveMetadataFieldProps = {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
};

export function RemoveMetadataField({ checked, disabled, onChange }: RemoveMetadataFieldProps) {
  return <div className="wide remove-metadata-field">
    <label className="checkbox-field">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      메타데이터 제거
    </label>
    <small>비활성화가 메타데이터의 보존을 보장하진 않습니다.</small>
  </div>;
}
