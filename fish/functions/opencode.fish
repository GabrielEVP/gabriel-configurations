function opencode --wraps=opencode --description 'opencode + Corral a la derecha mientras el agente vive'
    # Dentro de un pane de Herdr: abre la sidebar si falta, lanza el agente y
    # la cierra al salir. Fuera de Herdr no toca nada.
    if set -q HERDR_ENV; and set -q HERDR_PANE_ID
        command /home/gabriel/.local/bin/herdr-corral-ensure $HERDR_PANE_ID >/dev/null 2>&1
        command opencode $argv
        set -l rc $status
        command /home/gabriel/.local/bin/herdr-corral-remove $HERDR_PANE_ID >/dev/null 2>&1
        return $rc
    end
    command opencode $argv
end
