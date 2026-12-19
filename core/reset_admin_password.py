"""
Give a Pulse user (default: admin) a new random password and print it once.

On the Pi:  docker exec -it pulse_backend python /app/reset_admin_password.py [username]
The user is asked to change it after logging in. Only the hash is stored.
"""
import sys

from services.user_service import any_users_exist, ensure_initial_admin, reset_password


def main() -> int:
    username = sys.argv[1] if len(sys.argv) > 1 else "admin"
    try:
        if not any_users_exist():
            password = ensure_initial_admin()
            username = "admin"
        else:
            password = reset_password(username)
    except ValueError as e:
        print(f"Erro: {e}", file=sys.stderr)
        return 1
    print(f"Nova senha de '{username}': {password}")
    print("Ela não fica salva em texto em lugar nenhum: anote agora e troque depois de entrar.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
