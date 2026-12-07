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
  CreateNoteOptions,
  NoteUpdatePatch,
  UseNotesWorkspaceOptions,
  UseNotesWorkspaceResult,
  WorkspaceAttachment,
} from './useNotesWorkspace';

export { NoteList } from './NoteList';
export type { NoteListProps } from './NoteList';

export { NoteEditor } from './NoteEditor';
export type { NoteEditorNotice, NoteEditorProps } from './NoteEditor';

export { AiProposalTray } from './AiProposalTray';
export type {
  AcceptedProposalsBundle,
  AiProposalTrayProps,
  ProposalKind,
} from './AiProposalTray';

export { AiSelectionBar } from './AiSelectionBar';
export type { AiSelectionBarProps, SelectionAnchorRect } from './AiSelectionBar';

export { AiActivityPanel } from './AiActivityPanel';
export type { AiActivityDisplayEntry, AiActivityPanelProps } from './AiActivityPanel';

export {
  AI_ACTIVITY_EVENTS,
  AiQuotaError,
  AiRemoteError,
  appendLocalAiActivity,
  buildAiActivityStorageKey,
  extractLocalHeuristic,
  extractProposalsForNote,
  isAiQuotaError,
  isAiRemoteError,
  readLocalAiActivity,
  runSelectionQuickAction,
} from './aiLocalExtractor';
export type {
  AppendLocalAiActivityInput,
  ExtractProposalsInput,
  ExtractProposalsResult,
  LocalAiActivityEntry,
  RunSelectionQuickActionInput,
  SelectionQuickActionResult,
  SelectionQuickActionType,
} from './aiLocalExtractor';

export {
  TasksSidePanel,
  getTaskStatusPresentation,
  readStoredWorkspaceTasks,
  useWorkspaceTasks,
  writeStoredWorkspaceTasks,
} from './TasksSidePanel';
export type {
  CreateWorkspaceTaskInput,
  TasksFilterValue,
  TasksPanelNotice,
  TasksSidePanelProps,
  UseWorkspaceTasksResult,
  WorkspaceTaskItem,
  WorkspaceTaskStatus,
  WorkspaceTaskSubtask,
} from './TasksSidePanel';

export { NotesWorkspace, default } from './NotesWorkspace';
export type { NotesWorkspaceProps } from './NotesWorkspace';
