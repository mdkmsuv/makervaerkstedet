"""Local power buttons. No browser endpoint, forced shutdown or file deletion."""
import queue
import subprocess
import threading
from screen_geometry import screen_size, watch_screen
from update_status import STATUS_PATH, blocks_power, current_boot_id, message, read_status


HELPER = '/usr/local/sbin/elevhub-power'
ACTIONS = {'poweroff': ('Sluk', 'slukker'), 'reboot': ('Genstart', 'genstarter')}
# The kiosk passes the configured theme or school colours; this is the public red theme.
DEFAULT_ACCENT = ('#c62b2f', '#8c1d24')


def request_power(action, run=subprocess.run):
    if action not in ACTIONS:
        raise ValueError('Ukendt handling')
    run(['sudo', '-n', HELPER, action], check=True, capture_output=True, timeout=15)


class PowerControls:
    def __init__(self, root, parent, paused=lambda: False, before_power=None, accent=DEFAULT_ACCENT, button_factory=None):
        import tkinter as tk
        self.accent, self.accent_dark = accent
        self.tk, self.root, self.paused = tk, root, paused
        self.before_power = before_power
        self.dialog = None
        self.pending = False
        self.results = queue.Queue()
        watch_screen(root, self._screen_changed)
        self.frame = tk.Frame(parent, bg='white')
        # Pack before optional USB/battery information, so these stay visible.
        self.frame.pack(side='right', padx=(6, 10), fill='y', pady=8)
        self.buttons = []
        for action, (label, _) in ACTIONS.items():
            def ask(selected=action):
                self.ask(selected)
            if button_factory is None:
                button = tk.Button(self.frame, text=label, command=ask, font=('Metrophobic', 12),
                                   bg='white', fg='#333333', activebackground='#eaeaea',
                                   relief='solid', bd=1, padx=10, cursor='hand2')
            else:
                button = button_factory(self.frame, 'Power', text=label, command=ask)
            button.pack(side='left', fill='y', padx=3)
            self.buttons.append(button)

    def ask(self, action):
        if action not in ACTIONS or self.paused() or self.pending:
            return
        trigger = self.buttons[tuple(ACTIONS).index(action)]
        if self.dialog is not None:
            if self.trigger is trigger and self.dialog.grab_current() is self.dialog:
                self.dialog.lift()
                return
            self.cancel(restore_focus=False)
        self.trigger = trigger
        status = read_status(STATUS_PATH, boot_id=current_boot_id())
        if blocks_power(status):
            self._show_blocked(message(status))
            return
        tk = self.tk
        from toolbar_style import contrast_ink
        label, verb = ACTIONS[action]
        dialog = self.dialog = tk.Toplevel(self.root)
        dialog.title(label + ' computeren')
        dialog.configure(bg='white')
        dialog.resizable(False, False)
        dialog.transient(self.root)
        dialog.attributes('-topmost', True)
        dialog.protocol('WM_DELETE_WINDOW', self.cancel)
        dialog.bind('<Escape>', lambda _event: self.cancel())
        frame = tk.Frame(dialog, bg='white', padx=26, pady=24)
        frame.pack(fill='both', expand=True)
        tk.Label(frame, text=label + ' computeren?', bg='white', fg='#222222',
                 font=('Metrophobic', 21), anchor='w').pack(fill='x')
        tk.Label(frame, text=f'Før computeren {verb}, afslutter vi dine åbne værksteder.\n'
                 'Du kan gemme dit arbejde eller vælge at arbejde videre.\n\n'
                 'Næste gang starter du på en frisk. Dine gemte filer bliver bevaret.',
                 bg='white', fg='#444444', font=('Metrophobic', 13), justify='left',
                 wraplength=480, anchor='w').pack(fill='x', pady=(14, 18))
        self.status = tk.Label(frame, text='', bg='white', fg=self.message_colour(),
                               font=('Metrophobic', 12), wraplength=480, justify='left')
        self.status.pack(fill='x')
        choices = tk.Frame(frame, bg='white')
        choices.pack(fill='x', pady=(8, 0))
        self.cancel_button = tk.Button(choices, text='Arbejd videre', command=self.cancel,
                                      font=('Metrophobic', 13), bg='#eaeaea', fg='#333333',
                                      relief='flat', padx=18, pady=10)
        self.cancel_button.pack(side='left')
        self.confirm_button = tk.Button(choices, text='Ja, ' + label.lower(),
                                       command=lambda: self._confirm_dialog(dialog, action),
                                       font=('Metrophobic', 13), bg=self.accent, fg=contrast_ink(self.accent),
                                       activebackground=self.accent_dark, activeforeground=contrast_ink(self.accent_dark),
                                       relief='flat', padx=18, pady=10)
        self.confirm_button.pack(side='right')
        self._present(dialog)

    def _show_blocked(self, text):
        tk = self.tk
        dialog = self.dialog = tk.Toplevel(self.root)
        dialog.title('Opdatering i gang')
        dialog.configure(bg='white')
        dialog.resizable(False, False)
        dialog.transient(self.root)
        dialog.attributes('-topmost', True)
        dialog.protocol('WM_DELETE_WINDOW', self.cancel)
        dialog.bind('<Escape>', lambda _event: self.cancel())
        frame = tk.Frame(dialog, bg='white', padx=26, pady=24)
        frame.pack(fill='both', expand=True)
        tk.Label(frame, text='Vent med at slukke eller genstarte', bg='white', fg='#222222',
                 font=('Metrophobic', 21), anchor='w').pack(fill='x')
        tk.Label(frame, text=text or 'Opdateringen kører. Lad computeren være tændt.',
                 bg='white', fg=self.message_colour(), font=('Metrophobic', 13, 'bold'),
                 justify='left', wraplength=480, anchor='w').pack(fill='x', pady=(14, 18))
        self.cancel_button = tk.Button(frame, text='Luk besked', command=self.cancel,
                                       font=('Metrophobic', 13), bg='#eaeaea', fg='#333333',
                                       relief='flat', padx=18, pady=10)
        self.cancel_button.pack(anchor='e')
        self._present(dialog)

    def _present(self, dialog):
        dialog.update_idletasks()
        width, height = screen_size(self.root)
        x = max(0, (width - dialog.winfo_reqwidth()) // 2)
        y = max(60, (height - dialog.winfo_reqheight()) // 2)
        dialog.geometry(f'+{x}+{y}')
        dialog.grab_set()
        self.cancel_button.focus_set()

    def _screen_changed(self, _width, _height):
        # A transient hidden behind an editor can still hold Tk's grab.
        # cancel() leaves an already confirmed operation alone.
        self.cancel(restore_focus=False)

    def _confirm_dialog(self, dialog, action):
        if self.dialog is not dialog:
            return
        if dialog.grab_current() is not dialog:
            self.cancel(restore_focus=False)
            return
        self.confirm(action)

    def message_colour(self):
        from toolbar_style import contrast_ink
        return self.accent if contrast_ink(self.accent) == '#ffffff' else '#292524'

    def cancel(self, restore_focus=True):
        if self.pending:
            return
        if self.dialog is not None:
            self.dialog.grab_release()
            self.dialog.destroy()
            self.dialog = None
            if restore_focus:
                # X11 can give focus back to Chromium when the transient is
                # destroyed. Restore it for this explicit return to the dock.
                # Use Tk's own idle command so closing the whole kiosk in the
                # meantime cannot leave a registered Python callback behind.
                self.root.tk.call('after', 'idle', ('catch', ('focus', '-force', str(self.trigger))))

    def confirm(self, action):
        if self.pending or self.dialog is None:
            return
        if self.paused():
            self.cancel(restore_focus=False)
            return
        status = read_status(STATUS_PATH, boot_id=current_boot_id())
        if blocks_power(status):
            self.status.configure(text=message(status) or 'Opdateringen kører. Vent med at slukke eller genstarte.')
            return
        self.pending = True
        self.cancel_button.configure(state='disabled')
        self.confirm_button.configure(state='disabled')
        for button in self.buttons:
            button.configure(state='disabled')
        if self.before_power is not None:
            # A Tk grab/topmost confirmation must not cover the editor's
            # save/discard/continue dialog while the guardian is waiting.
            self.dialog.grab_release()
            self.dialog.withdraw()
            try:
                self.before_power(lambda: self._dispatch(action), reason='close', completed=self._guard_result)
            except Exception:
                self._guard_result({'state': 'error'})
            return
        self._dispatch(action)

    def _guard_result(self, result):
        if result.get('state') == 'completed':
            return
        self.pending = False
        self.cancel(restore_focus=False)
        for button in self.buttons:
            button.configure(state='normal')

    def _dispatch(self, action):
        self.dialog.deiconify()
        self.status.configure(text='Computeren ' + ACTIONS[action][1] + ' …')
        threading.Thread(target=self._request, args=(action,), daemon=True).start()
        self.root.after(100, self._result)

    def _request(self, action):
        try:
            request_power(action)
            self.results.put(True)
        except (OSError, subprocess.SubprocessError, ValueError):
            self.results.put(False)

    def _result(self):
        try:
            success = self.results.get_nowait()
        except queue.Empty:
            self.root.after(100, self._result)
            return
        if not success:
            self.pending = False
            self.status.configure(text='Computeren kunne ikke afslutte. Dine programmer er stadig åbne. '
                                  'Gå tilbage, og bed en voksen om hjælp.')
            self.cancel_button.configure(state='normal')
            self.confirm_button.configure(state='normal')
            for button in self.buttons:
                button.configure(state='normal')
            if self.paused():
                self.cancel(restore_focus=False)
            else:
                self._present(self.dialog)
