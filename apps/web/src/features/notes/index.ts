export {
  ImageCompressionError,
  compressImageFile,
  computeClampedDimensions,
  normalizeCompressedFileName,
} from './compressImage';
export type {
  CompressImageOptions,
  CompressedImageResult,
  DecodedImageSource,
  ImageCanvasEncoderInput,
  ImageCompressionErrorCode,
} from './compressImage';

export {
  VOICE_MIME_PREFERENCE,
  VOICE_WAVEFORM_BARS,
  getVoiceRecorderErrorMessage,
  pickSupportedVoiceMimeType,
  useVoiceRecorder,
} from './useVoiceRecorder';
export type {
  MediaRecorderConstructorLike,
  MediaRecorderLike,
  UseVoiceRecorderOptions,
  UseVoiceRecorderResult,
  VoiceRecorderError,
  VoiceRecorderErrorCode,
  VoiceRecorderStatus,
  VoiceRecordingResult,
} from './useVoiceRecorder';

export { resolveNoteCaptureType, useNotesWorkspace } from './useNotesWorkspace';
export type {
  AttachmentActionErrorCode,
  AttachmentActionResult,
  NoteUpdatePatch,
  UseNotesWorkspaceOptions,
  UseNotesWorkspaceResult,
  WorkspaceAttachment,
} from './useNotesWorkspace';

export { NoteList } from './NoteList';
export type { NoteListProps } from './NoteList';

export { NoteEditor } from './NoteEditor';
export type { NoteEditorProps } from './NoteEditor';

export { NotesWorkspace, default } from './NotesWorkspace';
export type { NotesWorkspaceProps } from './NotesWorkspace';
