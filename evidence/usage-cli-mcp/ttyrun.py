# Runs a command on a pseudo-terminal, answering each "Download? [" question
# in turn from a comma-separated list, and prints everything it showed.
import os, pty, select, sys

answers = [a.encode() + b"\n" for a in sys.argv[1].split(",")]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out, sent = b"", 0
while True:
    ready, _, _ = select.select([fd], [], [], 900)
    if not ready:
        break
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    out += data
    if out.count(b"Download? [") > sent and sent < len(answers):
        os.write(fd, answers[sent])
        sent += 1
os.waitpid(pid, 0)
sys.stdout.write(out.decode(errors="replace"))
