"""Canais de saída para a EQUIPE (ADR 0010): hoje só o e-mail. WhatsApp e Google Calendar são PRs futuros, com aval
próprio.

Tudo o que fala com a internet em nome do gabinete mora aqui, e só aqui: a regra `gabinete-smtp-so-nos-canais` do
Semgrep barra `smtplib` fora deste pacote. O que entra é um tipo FECHADO (tipo de aviso e id do card, ou contagens e
ids do resumo): nenhum campo de texto livre, então título de card, trecho de comentário e dado de cidadão não têm por
onde passar.
"""
