/* The privacy page: what the site records and why, written from the site's actual settings, plus a permission
   form that parents or guardians can print and sign. Edit the wording here if your contest needs something else. */
(function () {
  'use strict';

  const K = window.Kit;
  const el = K.el;
  const $ = (s) => document.querySelector(s);

  const p = (text) => el('p', null, text);
  const ul = (items) => el('ul', null, items.map((t) => el('li', null, t)));
  const days = (n) => (n === 1 ? '1 day' : n + ' days');

  function notice(site) {
    const box = K.clear($('#notice'));
    const who = site.organizerName || 'the contest organizers';
    const contact = site.organizerContact;
    const add = (...nodes) => nodes.forEach((n) => box.appendChild(n));

    add(el('h1', null, 'Privacy: what this site records'));
    add(p(`This site (“${site.siteName}”) runs math contests. It is run by ${who}` + (contact ? ` (contact: ${contact}).` : '.') +
      ' There are no ads, no tracking for advertising, and nothing here is sold or shared for marketing.'));
    if (!site.organizerName || !contact) {
      add(el('p', 'warn', 'The organizers have not added their contact details to this page yet. If you have a question, ask the person who invited you to the contest.'));
    }
    add(p('This page is written for participants and for their parents or guardians. Many participants are under 18, so the site is built to collect as little as possible.'));

    add(el('h2', null, 'What is stored'));
    const account = ['Your name, the username you choose, and your password. The password is stored only as a scrambled code (a “hash”); nobody, including the organizers, can read it.'];
    if (site.emailMode && site.emailMode !== 'off') account.push(`${site.emailLabel}${site.emailMode === 'optional' ? ' (optional)' : ''} — used only so the organizers can reach the right person about the contest.`);
    else account.push('No email address, phone number, birthday, school, address or photo is asked for.');
    account.push('Which team you are on, and the team’s name.');
    add(el('h3', null, 'Your account'), ul(account));
    add(el('h3', null, 'Your contest work'), ul([
      'The contests you enter, that you agreed to their rules, the answers you type (they are saved while you type, so nothing is lost and teammates can see them in team rounds), when they were typed or submitted, and how they were graded.',
      'In team and guts rounds your team’s answers are shared with your teammates. In individual rounds only you and the organizers see your answers.',
    ]));
    add(el('h3', null, 'Integrity monitoring during a contest'));
    add(p('To keep contests fair, the organizers can switch on monitoring for a contest. Before you enter a contest, the page lists exactly what that contest records, and you must agree before taking part. With everything switched on, the contest page:'));
    const d = window.Monitor.describe({ monitor: true, fullscreen: true, blockCopy: true, hideOnBlur: true, watermark: true, keyboardLock: true, shuffle: true });
    add(el('p', null, [el('strong', null, 'notes for the organizers:')]), ul(d.records));
    add(el('p', null, [el('strong', null, 'and also:')]), ul(d.does));
    add(el('p', null, [el('strong', null, d.never)]));
    add(p('The page can only notice things about itself. It cannot tell what you did somewhere else — only, for example, that the contest tab was not in front for 40 seconds. You are told on screen whenever something is noted. These notes are hints for a person to look at, never an automatic penalty: a video call, a notification or a weak connection causes them too. The organizers can also compare answers between participants (for example, the same unusual wrong answers).'));
    add(el('h3', null, 'Technical details'), ul([
      'A random ID is stored in your browser so the site can tell your devices apart (for example your laptop and your phone). It is not used anywhere else and says nothing about you.',
      'Your browser also keeps your login and the answers you are typing, so a refresh does not lose them. The site does not use cookies.',
      'The site does not store your network (IP) address. To slow down password guessing it keeps a scrambled, short-lived fingerprint of an address after failed attempts, for a few minutes. The company that hosts the site keeps ordinary short-term server logs, as every website host does.',
    ]));

    add(el('h2', null, 'Who can see it'));
    add(ul([
      'The organizers see accounts, teams, answers, scores and the integrity notes.',
      'Leaderboards and results show names (team names, or participants’ names in individual rounds) and scores. For each contest the organizers choose whether results are shown at all, and whether to everyone with the link or only to logged-in people who took part.',
      'Organizers may export results to a spreadsheet to work out rankings and prizes.',
      'The site runs on Vercel (hosting) with a PostgreSQL database service connected through Vercel. These companies store the data for the organizers and do not use it for anything else.',
    ]));

    add(el('h2', null, 'How long it is kept'));
    const keep = [];
    keep.push(site.retainIntegrityDays > 0
      ? `Integrity notes are deleted automatically ${days(site.retainIntegrityDays)} after a contest ends.`
      : 'Integrity notes are kept until the organizers delete them.');
    keep.push(site.retainAccountDays > 0
      ? `An account, with its results, is deleted automatically when it has not been used for ${days(site.retainAccountDays)}.`
      : 'Accounts and results are kept until the organizers delete them, or until you ask for them to be deleted.');
    keep.push('The organizers can delete an account, a team or a contest’s results at any time.');
    add(ul(keep));

    add(el('h2', null, 'Your choices'));
    add(ul([
      'You can change your name and password under “My account”.',
      `You — or your parent or guardian — can ask ${who} to show you what is stored about you, to correct it, or to delete your account and results` + (contact ? ` (${contact}).` : '.'),
      'Taking part is voluntary. If you do not agree with what a contest records, do not enter it, and talk to the organizers.',
    ]));

    add(el('h2', null, 'Children under 13'));
    add(p('If you are under 13, you may use this site only if your parent or guardian has given permission. Parents and guardians: you can review, correct or delete your child’s information at any time by contacting the organizers, and you can withdraw your permission, in which case the account is deleted. A printable permission form is at the end of this page.'));

    if (site.privacyExtra) {
      add(el('h2', null, 'More from the organizers'));
      site.privacyExtra.split(/\n{2,}/).forEach((para) => add(p(para)));
    }
    add(el('p', 'muted small', 'This page describes how this site works today. If the organizers change what is recorded, this page changes with it.'));
  }

  function form(site) {
    const box = K.clear($('#form'));
    const who = site.organizerName || 'the contest organizers';
    const add = (...nodes) => nodes.forEach((n) => box.appendChild(n));
    const line = (label) => el('p', null, [label + ' ', el('span', 'blank')]);
    add(el('h1', null, 'Permission form for parents and guardians'));
    add(p(`${site.siteName} — run by ${who}` + (site.organizerContact ? ` (${site.organizerContact})` : '')));
    add(p('My child would like to take part in online math contests on this site. I have read the privacy notice (the first part of this page, also at ' + location.origin + '/privacy.html). I understand that:'));
    add(ul([
      'my child will have an account with their name and a username' + (site.emailMode && site.emailMode !== 'off' ? `, and that a contact email (${site.emailLabel.toLowerCase()}) may be stored` : '') + ';',
      'the site stores my child’s answers and scores, and shows names and scores on leaderboards as described in the notice;',
      'during contests the page may note things such as leaving the contest tab, copying the problems or leaving fullscreen, and that it never records the screen, camera or microphone;',
      'I can ask the organizers at any time to show me, correct or delete my child’s information, and I can withdraw this permission.',
    ]));
    add(p('I give permission for my child to create an account and take part.'));
    add(line('Child’s name:'), line('Parent / guardian name:'), line('Signature:'), line('Date:'), line('Phone or email (optional):'));
    add(el('p', 'muted small', `Please return this form to ${who}.`));
  }

  async function init() {
    $('#print-btn').addEventListener('click', () => window.print());
    try {
      const d = await K.api({ action: 'status' });
      if (!d.ok) throw new Error(d.setup ? 'This site is still being set up.' : (d.error || 'The server returned an error.'));
      $('#contest-name').textContent = d.site.siteName + ' — privacy';
      document.title = d.site.siteName + ' — privacy';
      notice(d.site);
      form(d.site);
      K.showView('page');
    } catch (err) {
      $('#error-msg').textContent = err.message;
      K.showView('error');
    }
  }

  init();
})();
