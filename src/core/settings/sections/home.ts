import type { Section } from '../types';

export const home: Section = {
  id: 'home',
  label: 'Files',
  icon: 'Folder',
  fields: [
    { key: 'home.handoff', group: 'Chats', label: 'Carry a chat on beside the file Kea makes', type: 'toggle', default: true, help: 'When Kea makes or opens a file for something you asked in a new chat, the conversation carries on beside that file, with everything said so far.' },
    { key: 'chat.linkPreviews', group: 'Chats', label: 'Show link previews', type: 'toggle', default: true, advanced: true, help: 'A link you paste or type in a message shows as a card above the box, and Kea reads that page or document with your message. Off: links stay plain text.' },
    { key: 'chat.linkTextMax', group: 'Chats', label: 'How much of a linked page or document Kea reads', type: 'number', default: 30000, min: 2000, max: 200000, step: 1000, unit: 'characters', advanced: true, help: 'For each link or file card on a message. A longer one is cut off there, and Kea is told.' },
    { key: 'home.previews', group: 'Files', label: 'Show previews of files in Files', type: 'toggle', default: true },
    {
      key: 'home.cardSize',
      label: 'Card size',
      type: 'select',
      default: 'medium',
      options: [
        { value: 'small', label: 'Small' },
        { value: 'medium', label: 'Medium' },
        { value: 'large', label: 'Large' }
      ]
    },
    { key: 'home.descriptions', label: 'Show descriptions on cards', type: 'toggle', default: false },
    { key: 'home.previewOnline', label: 'Make previews of online-only cloud files', type: 'toggle', default: false, advanced: true, help: 'Downloads those files to this PC to draw their preview.' },
    { key: 'home.showAllTypes', label: 'Show every file type in folders', type: 'toggle', default: false, advanced: true, help: 'Normally Files only lists files Kea can open.' },
    { key: 'home.showHidden', label: 'Show hidden files and folders', type: 'toggle', default: false, advanced: true },
    { key: 'home.previewMaxMb', label: 'Skip previews for files bigger than', type: 'number', default: 80, min: 1, max: 2000, unit: 'MB', advanced: true }
  ]
};
