import { useEffect, useRef } from 'react';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { Placeholder } from '@tiptap/extension-placeholder';
import { updateTask } from '../model';

/** Rich notes for a task, saved as HTML shortly after typing stops. */
export function NotesEditor({ taskId, html }: { taskId: string; html: string }) {
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSaved = useRef(html);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: true, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: 'Add notes, links, checklists…' }),
    ],
    content: html || '',
    editorProps: { attributes: { class: 'notes', dir: 'auto' } },
    onUpdate: ({ editor }) => {
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => save(editor), 600);
    },
    onBlur: ({ editor }) => save(editor),
  });

  function save(ed: Editor) {
    clearTimeout(saveTimer.current);
    const out = ed.isEmpty ? '' : ed.getHTML();
    if (out !== lastSaved.current) {
      lastSaved.current = out;
      void updateTask(taskId, { notes: out });
    }
  }

  // Show edits from another device when this editor is not being typed in.
  useEffect(() => {
    if (!editor || editor.isFocused || html === lastSaved.current) return;
    lastSaved.current = html;
    editor.commands.setContent(html || '', { emitUpdate: false });
  }, [editor, html]);

  // Save on close.
  useEffect(() => () => {
    if (editor && !editor.isDestroyed) save(editor);
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!editor) return null;
  const btn = (label: string, title: string, active: boolean, run: () => void) => (
    <button
      type="button"
      className={`tb ${active ? 'on' : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {label}
    </button>
  );
  const chain = () => editor.chain().focus();

  return (
    <div className="notes-wrap">
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        {btn('B', 'Bold', editor.isActive('bold'), () => chain().toggleBold().run())}
        {btn('I', 'Italic', editor.isActive('italic'), () => chain().toggleItalic().run())}
        {btn('U', 'Underline', editor.isActive('underline'), () => chain().toggleUnderline().run())}
        {btn('S', 'Strikethrough', editor.isActive('strike'), () => chain().toggleStrike().run())}
        <span className="tb-sep" />
        {btn('H', 'Heading', editor.isActive('heading', { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
        {btn('•', 'Bulleted list', editor.isActive('bulletList'), () => chain().toggleBulletList().run())}
        {btn('1.', 'Numbered list', editor.isActive('orderedList'), () => chain().toggleOrderedList().run())}
        {btn('☑', 'Checklist', editor.isActive('taskList'), () => chain().toggleTaskList().run())}
        {btn('❝', 'Quote', editor.isActive('blockquote'), () => chain().toggleBlockquote().run())}
        {btn('</>', 'Code', editor.isActive('codeBlock'), () => chain().toggleCodeBlock().run())}
        <span className="tb-sep" />
        {btn('🔗', 'Link', editor.isActive('link'), () => {
          const prev = editor.getAttributes('link').href as string | undefined;
          const url = prompt('Link address', prev || 'https://');
          if (url === null) return;
          if (!url.trim() || url === 'https://') chain().extendMarkRange('link').unsetLink().run();
          else chain().extendMarkRange('link').setLink({ href: url.trim() }).run();
        })}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
