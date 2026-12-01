"""Native, keyboard-operable ttk buttons for the student dock."""
import tkinter as tk
from tkinter import ttk


def contrast_ink(colour):
    """Choose the more legible of black and white for any school colour."""
    rgb = [int(colour[i:i+2], 16) / 255 for i in (1, 3, 5)]
    linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in rgb]
    luminance = sum(v * w for v, w in zip(linear, (.2126, .7152, .0722)))
    return '#ffffff' if 1.05 / (luminance + .05) >= (luminance + .05) / .05 else '#000000'


def mix(colour, ink, fraction):
    channels = [round(int(colour[i:i+2], 16) * (1-fraction) + int(ink[i:i+2], 16) * fraction)
                for i in (1, 3, 5)]
    return '#' + ''.join(f'{v:02x}' for v in channels)


class ToolbarStyle:
    def __init__(self, root):
        self.root = root
        self.style = ttk.Style(root)
        self.images = {}
        self.home_icon = tk.PhotoImage(master=root, width=19, height=18)
        for i in range(8):
            for x in (8-i, 9+i):
                self.home_icon.put('#202124', to=(x, 1+i, x+2, 3+i))
        for rect in ((3, 8, 5, 16), (14, 8, 16, 16), (3, 14, 8, 16), (11, 14, 16, 16),
                     (7, 10, 9, 16), (10, 10, 12, 16), (7, 10, 12, 12)):
            self.home_icon.put('#202124', to=rect)
        for role in ('Home', 'Quiet', 'Power'):
            name = role + '.Toolbar'
            normal, hover, focus, active_focus = [
                tk.PhotoImage(master=root, width=24, height=24) for _ in range(4)]
            self.images[role] = normal, hover, focus, active_focus
            self.style.element_create(name, 'image', normal, ('focus', 'active', active_focus),
                                      ('focus', focus), ('active', hover), border=9, padding=0, sticky='nsew')
            self.style.layout(name + '.TButton', [(name, {'sticky':'nsew', 'children':[
                ('Button.padding', {'sticky':'nsew', 'children':[('Button.label', {'sticky':''})]})]})])

    @staticmethod
    def _face(image, background, face, outline):
        image.put(background, to=(0, 0, 24, 24))
        # Nine-slice corners keep their radius as labels grow or wrap.
        def rounded(inset, colour):
            for row, trim in enumerate((4, 2, 1, 1)):
                for y in (inset + row, 23 - inset - row):
                    image.put(colour, to=(inset+trim, y, 24-inset-trim, y+1))
            image.put(colour, to=(inset, inset+4, 24-inset, 20-inset))
        rounded(0, face)
        if outline:
            rounded(2, outline)
            rounded(4, face)

    def apply(self, background, dark, family):
        ink = contrast_ink(background)
        for role, face, hover in (
                ('Home', '#ffffff', '#eeedeb'), ('Quiet', background, dark),
                ('Power', mix(background, ink, .14), dark)):
            normal, active, focus, active_focus = self.images[role]
            for image, fill, ring in ((normal,face,None), (active,hover,None),
                                      (focus,face,contrast_ink(face)), (active_focus,hover,contrast_ink(hover))):
                self._face(image, background, fill, ring)
            name = role + '.Toolbar.TButton'
            self.style.configure(name, foreground=contrast_ink(face), borderwidth=0, anchor='center',
                                 font=(family, -16, 'bold') if role == 'Home' else (family, -15),
                                 padding=(14 if role == 'Home' else 10, 0), width=0)
            self.style.map(name, foreground=[('disabled', mix(face, contrast_ink(face), .60)),
                                             ('active', contrast_ink(hover))])

    def button(self, parent, role='Quiet', **options):
        if role == 'Home':
            options.update(image=self.home_icon, compound='left')
        return ttk.Button(parent, style=role + '.Toolbar.TButton', cursor='hand2', takefocus=True, **options)
