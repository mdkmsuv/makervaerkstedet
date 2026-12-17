"""Private A1 mini snapshots. No plate decisions, queue writes or live-view updates."""
from datetime import datetime, timezone
import io
import logging
import re
import shutil
import tempfile
import threading
from pathlib import Path

from PIL import Image

from .core import IDLE

log = logging.getLogger(__name__)
IDLE_SECONDS = 20 * 60
MIN_FREE_BYTES = 256 * 1024 * 1024


class PrintPhotos:
    def __init__(self, queue, cameras, stopping):
        self.queue = queue
        self.cameras = cameras
        self.stopping = stopping
        self.threads = {}

    def join(self):
        for thread in self.threads.values():
            thread.join()
        self.threads.clear()

    def tick(self):
        """Called from the scheduler, never on a printer's telemetry thread."""
        if self.cameras is None or self.queue.demo or self.stopping.is_set():
            return
        try:
            self.threads = {k: t for k, t in self.threads.items() if t.is_alive()}
            due = []
            with self.queue.lock:
                for pid, printer in self.queue.printers.items():
                    cycle = printer.get('photo_cycle')
                    if not cycle or pid in self.threads:
                        continue
                    if not self.queue.online(printer):
                        printer.pop('photo_cycle', None)
                        continue
                    if cycle['pending']:
                        cycle['pending'] = False
                        due.append((pid, cycle, 'faerdig'))
                    elif self.queue.clock() - cycle['finished'] >= IDLE_SECONDS:
                        due.append((pid, cycle, 'inaktiv-20-min'))
            for pid, cycle, stage in due:
                thread = threading.Thread(target=self._after_print, args=(pid, cycle, stage),
                                          name='print-photo', daemon=True)
                thread.start()
                self.threads[pid] = thread
        except Exception as error:
            log.warning('Planlægning af printfoto mislykkedes (%s)', type(error).__name__)

    def _after_print(self, pid, cycle, stage):
        try:
            self.save(self._capture(pid, cycle['job'], stage, cycle))
        finally:
            if stage == 'inaktiv-20-min':
                with self.queue.lock:
                    printer = self.queue.printers.get(pid, {})
                    if printer.get('photo_cycle') is cycle:
                        printer.pop('photo_cycle')

    def before_start(self, job):
        if self.cameras is not None and not self.queue.demo:
            return self._capture(job['printer_id'], job['id'], 'foer-start', None)

    def _valid(self, pid, job_id, cycle):
        # Caller holds the queue lock only for state checks, never for camera I/O.
        printer = self.queue.printers[pid]
        if (self.stopping.is_set() or not self.queue.online(printer) or printer['error']
                or self.queue.configs[pid].get('model') != 'A1 mini'):
            return False
        if cycle is not None:
            return printer.get('photo_cycle') is cycle and printer['state'] in IDLE
        job = self.queue.get_job(job_id)
        return (job['status'] == 'preparing' and job['printer_id'] == pid and printer['enabled']
                and not self.queue.paused and self.queue.stopped(printer)
                and self.queue.bed_is_clear(printer, for_dispatch=True))

    def _capture(self, pid, job_id, stage, cycle):
        try:
            with self.queue.lock:
                if not self._valid(pid, job_id, cycle):
                    return
            # Serialize with manual snapshots, without changing latest.jpg or camera.json.
            lock = self.cameras.lock(pid)
            # A manual read can take the full 18 s camera timeout. Wait for
            # that read, then revalidate the cycle before using the camera.
            if not lock.acquire(timeout=19):
                raise TimeoutError('Camera busy')
            try:
                with self.queue.lock:
                    if not self._valid(pid, job_id, cycle):
                        return
                    config = dict(self.queue.configs[pid])
                self.cameras.load(pid)  # Includes camera/printer serial check.
                jpeg = self.cameras.capture_image(config, self.queue.folder / 'certificates')
                stamp = datetime.fromtimestamp(self.cameras.clock(), timezone.utc)
                with self.queue.lock:
                    if self.queue.configs[pid] != config or not self._valid(pid, job_id, cycle):
                        return
                return pid, job_id, stage, stamp, jpeg
            finally:
                lock.release()
        except Exception as error:
            log.warning('Intet printfoto for %s ved %s (%s)', pid, stage, type(error).__name__)

    def save(self, frame):
        if frame is None:
            return
        pid, job_id, stage, stamp, jpeg = frame
        temporary = None
        try:
            if not re.fullmatch('[a-f0-9]{32}', job_id):
                raise ValueError('Invalid photo identifier')
            folder = self.cameras.folder / pid / 'print-photos'
            for path in (self.cameras.folder, folder.parent, folder):
                if path.is_symlink() or getattr(path, 'is_junction', lambda: False)():
                    raise ValueError('Redirected archive')
            folder.mkdir(exist_ok=True)
            if shutil.disk_usage(folder).free < MIN_FREE_BYTES:
                raise OSError('Low disk space')
            target = folder / f'{stamp:%Y%m%dT%H%M%SZ}-{job_id}-{stage}.webp'
            with Image.open(io.BytesIO(jpeg), formats=['JPEG']) as image:
                with tempfile.NamedTemporaryFile(dir=folder, delete=False) as output:
                    temporary = Path(output.name)
                    image.convert('RGB').save(output, 'WEBP', quality=85, method=4)
            temporary.replace(target)
        except Exception as error:
            log.warning('Kunne ikke gemme printfoto for %s ved %s (%s)', pid, stage, type(error).__name__)
        finally:
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    log.warning('Kunne ikke fjerne midlertidigt printfoto for %s', pid)
