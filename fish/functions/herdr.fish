function herdr --wraps=herdr --description 'herdr + reclamar panes de Corral tras restaurar sesión'
    # Herdr 0.9.5 no relanza panes de plugin al restaurar: vuelven como shell.
    # Reclámalos en segundo plano mientras el cliente se adjunta.
    if test (count $argv) -eq 0; and not set -q HERDR_ENV
        command sh -c 'for d in 2 5 10; do sleep $d; /home/gabriel/.local/bin/herdr-corral-open --heal >/dev/null 2>&1; done' &
        disown
    end
    command herdr $argv
end
