// The look: tokens, contrast pairs and base controls. Import './look/fonts' and
// './look/base.css' once at the app entry; they are side effects, so they aren't re-exported.
export * from './tokens';
export * from './contrast';
export { Button, type ButtonProps, type ButtonVariant } from './Button';
export { TextField, type TextFieldProps } from './TextField';
export { TextArea, type TextAreaProps } from './TextArea';
export { Select, type SelectProps } from './Select';
export { RadioGroup, type RadioGroupProps, type RadioOption } from './RadioGroup';
export { Alert, type AlertProps, type AlertTone } from './Alert';
export { StatusChip, type StatusChipProps } from './StatusChip';
export { GraduatedBar, clampPercent, type GraduatedBarProps } from './GraduatedBar';
export { SectionLabel, type SectionLabelProps } from './SectionLabel';
export { Checkbox, type CheckboxProps } from './Checkbox';
export { FileField, type FileFieldProps } from './FileField';
export {
  DimensionRuler,
  formatMeasure,
  rulerPercent,
  type DimensionRulerProps,
} from './DimensionRuler';
export {
  FeatureControlFrame,
  toleranceStatus,
  type FeatureControlFrameProps,
  type ToleranceStatus,
} from './FeatureControlFrame';
export {
  InspectionStamp,
  type InspectionStampProps,
  type ScanStampKind,
  type StampMark,
  type StampVerdict,
} from './InspectionStamp';
export {
  InspectionStrip,
  type InspectionEntry,
  type InspectionStripProps,
} from './InspectionStrip';
// Look B · Gauge panel: the status page and the first-run wizard.
export { AnswerBlock, ANSWER_WORDS, type AnswerAction, type AnswerBlockProps } from './AnswerBlock';
export {
  GaugeGrid,
  GaugeTile,
  GAUGE_WORDS,
  type GaugeGridProps,
  type GaugeState,
  type GaugeTileProps,
} from './GaugeTile';
export {
  WizardFrame,
  type WizardFrameProps,
  type WizardPrimary,
  type WizardProgress,
} from './WizardFrame';
export { ChoiceList, type Choice, type ChoiceListProps } from './ChoiceList';
export { ITDetails, IT_DETAILS_LABEL, type ITDetailsProps } from './ITDetails';
export { StepsList, type StepsListProps } from './StepsList';
export {
  UploadTracker,
  trackerAfterRefusal,
  trackerAfterSave,
  type UploadTrackerState,
} from './UploadTracker';
// Look B · Folded sheet (plan plain-words-help): the Plain words fold.
export {
  FoldSection,
  FoldSheet,
  FOLD_WORDS,
  type FoldSectionProps,
  type FoldSheetProps,
} from './FoldSheet';
export { useRememberedOpen } from './remembered';
